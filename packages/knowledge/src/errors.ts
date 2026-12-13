import type { AppError, ErrorCode } from "@nexvision/shared";

export class KnowledgeError extends Error implements AppError {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly retryable?: boolean;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: ErrorCode,
    message: string,
    statusCode: number,
    options?: { readonly retryable?: boolean; readonly details?: Record<string, unknown> },
  ) {
    super(message);
    this.name = "KnowledgeError";
    this.code = code;
    this.statusCode = statusCode;
    if (options?.retryable !== undefined) this.retryable = options.retryable;
    if (options?.details !== undefined) this.details = options.details;
  }
}
