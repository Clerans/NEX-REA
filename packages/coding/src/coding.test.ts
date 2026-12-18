import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodingWorkspaceManager, resolveSafeRepoPath, validateAllowedCodingCommand, DEFAULT_CODING_COMMAND_POLICY } from "./index.js";

describe("@nexvision/coding Security & Workspace Manager", () => {
  let tmpRepo: string;

  beforeAll(async () => {
    tmpRepo = await fs.mkdtemp(path.join(os.tmpdir(), "nexvision-coding-test-"));
    await fs.mkdir(path.join(tmpRepo, "src"), { recursive: true });
    await fs.writeFile(path.join(tmpRepo, "src", "math.ts"), "export const add = (a: number, b: number) => a - b;\n");
    await fs.writeFile(path.join(tmpRepo, ".env"), "SECRET_KEY=top_secret_123\n");
  });

  afterAll(async () => {
    await fs.rm(tmpRepo, { recursive: true, force: true });
  });

  it("blocks path traversal, absolute escapes, and sensitive .env files", async () => {
    await expect(resolveSafeRepoPath(tmpRepo, "../../etc/passwd")).rejects.toThrow(/traversal/i);
    await expect(resolveSafeRepoPath(tmpRepo, "/etc/passwd")).rejects.toThrow(/Absolute/i);
    await expect(resolveSafeRepoPath(tmpRepo, ".env")).rejects.toThrow(/sensitive/i);

    const okPath = await resolveSafeRepoPath(tmpRepo, "src/math.ts");
    expect(okPath).toContain("math.ts");
  });

  it("blocks shell escapes, unauthorized commands, and destructive git subcommands", () => {
    expect(() => validateAllowedCodingCommand("bash", ["-c", "ls"], DEFAULT_CODING_COMMAND_POLICY)).toThrow();
    expect(() => validateAllowedCodingCommand("git", ["push", "--force"], DEFAULT_CODING_COMMAND_POLICY)).toThrow();
    expect(() => validateAllowedCodingCommand("git", ["status; rm -rf /"], DEFAULT_CODING_COMMAND_POLICY)).toThrow();
    expect(() => validateAllowedCodingCommand("git", ["status"], DEFAULT_CODING_COMMAND_POLICY)).not.toThrow();
    expect(() => validateAllowedCodingCommand("npm", ["run", "typecheck"], DEFAULT_CODING_COMMAND_POLICY)).not.toThrow();
  });

  it("lists files, generates unified diff, and applies approved patches", async () => {
    const mgr = new CodingWorkspaceManager(tmpRepo);
    const files = await mgr.listFiles();
    expect(files).toContain("src/math.ts");

    const orig = await mgr.readFile("src/math.ts");
    const diff = await mgr.generateUnifiedDiff([
      {
        relativePath: "src/math.ts",
        originalContent: orig,
        proposedContent: "export const add = (a: number, b: number) => a + b;\n",
      },
    ]);
    expect(diff.changedFiles).toEqual(["src/math.ts"]);
    expect(diff.diffText).toContain("+export const add = (a: number, b: number) => a + b;");

    await mgr.applyApprovedPatches([
      {
        relativePath: "src/math.ts",
        originalContent: orig,
        proposedContent: "export const add = (a: number, b: number) => a + b;\n",
      },
    ]);
    const updated = await mgr.readFile("src/math.ts");
    expect(updated).toContain("a + b");
  });
});
