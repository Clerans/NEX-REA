export type ErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "PROVIDER_ERROR"
  | "PROVIDER_TIMEOUT"
  | "SSRF_BLOCKED"
  | "TOOL_DENIED"
  | "TOOL_TIMEOUT"
  | "BUDGET_EXCEEDED"
  | "MCP_ERROR"
  | "INTERNAL_ERROR";

export interface AppError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly statusCode: number;
  readonly retryable?: boolean;
  readonly details?: Record<string, unknown>;
}

export type Result<T, E = AppError> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export const ok = <T>(value: T): Result<T, never> => ({
  ok: true,
  value,
});

export const err = <E>(error: E): Result<never, E> => ({
  ok: false,
  error,
});

export const appError = (
  code: ErrorCode,
  message: string,
  statusCode: number,
  options?: { readonly retryable?: boolean; readonly details?: Record<string, unknown> },
): AppError => ({
  code,
  message,
  statusCode,
  ...(options?.retryable !== undefined ? { retryable: options.retryable } : {}),
  ...(options?.details !== undefined ? { details: options.details } : {}),
});
