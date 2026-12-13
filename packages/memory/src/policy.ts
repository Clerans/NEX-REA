import type { AppError, ErrorCode } from "@nexvision/shared";

export class MemoryError extends Error implements AppError {
  public readonly code: ErrorCode;
  public readonly statusCode: number;

  constructor(code: ErrorCode, message: string, statusCode: number) {
    super(message);
    this.name = "MemoryError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

const MAX_MEMORY_CONTENT_CHARS = 16_000;

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/, // OpenAI / Anthropic / OpenRouter style secret keys
  /\bAIza[0-9A-Za-z_-]{20,}\b/, // Google API keys
  /\bghp_[A-Za-z0-9]{20,}\b/, // GitHub PAT
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/i,
];

export function assertSafeMemoryContent(title: string, content: string): void {
  if (!title.trim()) {
    throw new MemoryError("VALIDATION_ERROR", "Memory title is required.", 400);
  }
  if (!content.trim()) {
    throw new MemoryError("VALIDATION_ERROR", "Memory content cannot be empty.", 400);
  }
  if (content.length > MAX_MEMORY_CONTENT_CHARS) {
    throw new MemoryError(
      "VALIDATION_ERROR",
      `Memory entry exceeds maximum length (${MAX_MEMORY_CONTENT_CHARS} characters).`,
      400,
    );
  }
  for (const pat of SECRET_PATTERNS) {
    if (pat.test(content) || pat.test(title)) {
      throw new MemoryError(
        "VALIDATION_ERROR",
        "Potential API key or private credential detected; secrets must be stored in the encrypted Provider Vault, never in project memory.",
        400,
      );
    }
  }
}

export function isMemoryActive(
  entry: { readonly status: string; readonly expiresAt: Date | null },
  now: Date = new Date(),
): boolean {
  if (entry.status !== "APPROVED") return false;
  if (entry.expiresAt && entry.expiresAt.getTime() <= now.getTime()) return false;
  return true;
}
