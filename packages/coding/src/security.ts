import fs from "node:fs/promises";
import path from "node:path";
import { appError } from "@nexvision/shared";
import { redactSensitiveText } from "@nexvision/tools";
import type { CodingCommandPolicy } from "./types.js";

const SHELL_METACHAR_RE = /[;&|`$<>()\r\n]/;
const BANNED_FILES_RE = /(?:^|[/\\])(?:\.env(?:\..*)?|\.git[/\\](?:config|credentials)|id_rsa|id_ed25519)$/i;

const ALLOWED_GIT_SUBCOMMANDS = new Set(["status", "diff", "log", "show", "branch"]);
const ALLOWED_NPM_SUBCOMMANDS = new Set(["test", "run"]);
const ALLOWED_NPM_SCRIPTS = new Set(["test", "typecheck", "build", "lint"]);

/**
 * Resolves a relative file path strictly inside an authorized repository root.
 * Blocks null bytes, '..', symlink escapes, and sensitive secret files (.env, .git/config).
 */
export const resolveSafeRepoPath = async (repoRoot: string, relativePath: string): Promise<string> => {
  if (!relativePath || relativePath.includes("\0")) {
    throw appError("VALIDATION_ERROR", "Invalid repository file path.", 400);
  }
  if (path.isAbsolute(relativePath)) {
    throw appError("FORBIDDEN", "Absolute paths outside repository root are prohibited.", 403);
  }

  const realRoot = await fs.realpath(repoRoot);
  const candidate = path.resolve(realRoot, relativePath);
  const rel = path.relative(realRoot, candidate);

  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw appError("FORBIDDEN", `Path traversal blocked for '${relativePath}'.`, 403);
  }
  if (BANNED_FILES_RE.test(rel)) {
    throw appError("FORBIDDEN", `Access to sensitive file '${rel}' is prohibited.`, 403);
  }

  // If target already exists, verify symlink target also stays inside realRoot
  try {
    const realTarget = await fs.realpath(candidate);
    const realRel = path.relative(realRoot, realTarget);
    if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) {
      throw appError("FORBIDDEN", `Symlink escape blocked for '${relativePath}'.`, 403);
    }
    return realTarget;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return candidate;
    }
    throw err;
  }
};

export const validateAllowedCodingCommand = (
  command: string,
  args: readonly string[],
  policy: CodingCommandPolicy,
): void => {
  const baseCmd = path.basename(command).replace(/\.exe$/i, "").toLowerCase();
  if (!policy.allowedCommands.includes(baseCmd) || SHELL_METACHAR_RE.test(command)) {
    throw appError("FORBIDDEN", `Command '${command}' is not permitted by coding agent policy.`, 403);
  }

  for (const arg of args) {
    if (SHELL_METACHAR_RE.test(arg) || arg.includes("\0")) {
      throw appError("FORBIDDEN", "Shell metacharacters are forbidden in command arguments.", 403);
    }
  }

  if (baseCmd === "git") {
    const sub = args[0] ?? "";
    if (!ALLOWED_GIT_SUBCOMMANDS.has(sub)) {
      throw appError("FORBIDDEN", `Git subcommand '${sub}' is not allowed without explicit approval.`, 403);
    }
    if (args.includes("-c") || args.includes("--exec-path") || args.includes("--upload-pack")) {
      throw appError("FORBIDDEN", "Dangerous git flags are forbidden.", 403);
    }
  } else if (baseCmd === "npm") {
    const sub = args[0] ?? "";
    if (!ALLOWED_NPM_SUBCOMMANDS.has(sub)) {
      throw appError("FORBIDDEN", `npm subcommand '${sub}' is not permitted.`, 403);
    }
    if (sub === "run") {
      const script = args[1] ?? "";
      if (!ALLOWED_NPM_SCRIPTS.has(script)) {
        throw appError("FORBIDDEN", `npm script '${script}' is not in the verification allowlist.`, 403);
      }
    }
  } else if (baseCmd === "npx") {
    if (args[0] !== "vitest" || args[1] !== "run") {
      throw appError("FORBIDDEN", "npx is restricted to 'npx vitest run' verification.", 403);
    }
  }
};

export const sanitizeCommandOutput = (raw: string, maxBytes: number): string => {
  const redacted = redactSensitiveText(raw);
  const buf = Buffer.from(redacted, "utf8");
  if (buf.byteLength <= maxBytes) return redacted;
  return `${buf.subarray(0, maxBytes).toString("utf8")}\n...[TRUNCATED]`;
};
