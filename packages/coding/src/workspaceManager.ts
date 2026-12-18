import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { appError } from "@nexvision/shared";
import { resolveSafeRepoPath, sanitizeCommandOutput, validateAllowedCodingCommand } from "./security.js";
import {
  DEFAULT_CODING_COMMAND_POLICY,
  type CodeChangeSetResult,
  type CodingCommandPolicy,
  type CodingExecutionOutput,
  type ProposedFilePatch,
} from "./types.js";

export class CodingWorkspaceManager {
  constructor(
    private readonly repoRoot: string,
    private readonly policy: CodingCommandPolicy = DEFAULT_CODING_COMMAND_POLICY,
  ) {}

  public async listFiles(maxEntries = 200): Promise<string[]> {
    const realRoot = await fs.realpath(this.repoRoot);
    const results: string[] = [];

    const walk = async (dir: string): Promise<void> => {
      if (results.length >= maxEntries) return;
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (results.length >= maxEntries) break;
        if (entry.name === ".git" || entry.name === "node_modules" || entry.name === "dist") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
        } else {
          results.push(path.relative(realRoot, full).replace(/\\/g, "/"));
        }
      }
    };

    await walk(realRoot);
    return results;
  }

  public async readFile(relativePath: string, maxBytes = 128 * 1024): Promise<string> {
    const safePath = await resolveSafeRepoPath(this.repoRoot, relativePath);
    const content = await fs.readFile(safePath, "utf8");
    if (Buffer.byteLength(content, "utf8") > maxBytes) {
      throw appError("VALIDATION_ERROR", `File '${relativePath}' exceeds read limit (${maxBytes} bytes).`, 413);
    }
    return content;
  }

  public async runAllowedCommand(
    command: string,
    args: readonly string[],
  ): Promise<CodingExecutionOutput> {
    validateAllowedCodingCommand(command, args, this.policy);
    const realRoot = await fs.realpath(this.repoRoot);
    const started = Date.now();

    return await new Promise<CodingExecutionOutput>((resolve) => {
      const child = spawn(command, [...args], {
        cwd: realRoot,
        shell: false,
        env: {
          PATH: process.env.PATH ?? "",
          NODE_ENV: "test",
          HOME: process.env.HOME ?? process.env.USERPROFILE ?? realRoot,
        },
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, this.policy.timeoutMs);

      child.stdout.on("data", (d: Buffer) => stdoutChunks.push(d));
      child.stderr.on("data", (d: Buffer) => stderrChunks.push(d));

      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({
          command,
          args,
          exitCode: code ?? (timedOut ? 124 : 1),
          stdout: sanitizeCommandOutput(Buffer.concat(stdoutChunks).toString("utf8"), this.policy.maxOutputBytes),
          stderr: sanitizeCommandOutput(Buffer.concat(stderrChunks).toString("utf8"), this.policy.maxOutputBytes),
          durationMs: Date.now() - started,
          timedOut,
        });
      });
    });
  }

  public async generateUnifiedDiff(patches: readonly ProposedFilePatch[]): Promise<CodeChangeSetResult> {
    const changedFiles: string[] = [];
    const diffSections: string[] = [];

    for (const patch of patches) {
      // Verify every proposed path is strictly inside repoRoot before staging a diff
      await resolveSafeRepoPath(this.repoRoot, patch.relativePath);
      const norm = patch.relativePath.replace(/\\/g, "/");
      changedFiles.push(norm);
      const oldLines = (patch.originalContent ?? "").split("\n");
      const newLines = patch.proposedContent.split("\n");

      diffSections.push(
        `--- a/${norm}`,
        `+++ b/${norm}`,
        `@@ -1,${oldLines.length} +1,${newLines.length} @@`,
        ...oldLines.map((l) => `-${l}`),
        ...newLines.map((l) => `+${l}`),
      );
    }

    return {
      changedFiles,
      diffText: diffSections.join("\n"),
    };
  }

  public async applyApprovedPatches(patches: readonly ProposedFilePatch[]): Promise<readonly string[]> {
    const applied: string[] = [];
    for (const patch of patches) {
      const safePath = await resolveSafeRepoPath(this.repoRoot, patch.relativePath);
      await fs.mkdir(path.dirname(safePath), { recursive: true });
      await fs.writeFile(safePath, patch.proposedContent, "utf8");
      applied.push(patch.relativePath.replace(/\\/g, "/"));
    }
    return applied;
  }
}
