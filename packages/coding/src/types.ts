export interface CodingCommandPolicy {
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  readonly allowedCommands: readonly string[];
}

export const DEFAULT_CODING_COMMAND_POLICY: CodingCommandPolicy = {
  timeoutMs: 30_000,
  maxOutputBytes: 256 * 1024,
  allowedCommands: ["git", "npm", "npx", "node"],
};

export interface CodingExecutionOutput {
  readonly command: string;
  readonly args: readonly string[];
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
  readonly timedOut: boolean;
}

export interface ProposedFilePatch {
  readonly relativePath: string;
  readonly originalContent: string | null;
  readonly proposedContent: string;
}

export interface CodeChangeSetResult {
  readonly changedFiles: readonly string[];
  readonly diffText: string;
}
