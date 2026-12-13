import type { AppError, ErrorCode } from "@nexvision/shared";

export interface NormalizedHttpError {
  readonly statusCode: number;
  readonly body: {
    readonly error: {
      readonly code: ErrorCode;
      readonly message: string;
      readonly correlationId: string;
      readonly retryable?: boolean;
      readonly details?: Record<string, unknown>;
    };
  };
  readonly isInternal: boolean;
}

const isAppError = (err: unknown): err is AppError =>
  typeof err === "object" &&
  err !== null &&
  "code" in err &&
  "message" in err &&
  "statusCode" in err &&
  typeof (err as AppError).statusCode === "number";

interface ZodIssueLike {
  readonly path: ReadonlyArray<PropertyKey>;
  readonly message: string;
}

const isZodErrorLike = (err: unknown): err is { readonly name: string; readonly issues: readonly ZodIssueLike[] } =>
  typeof err === "object" &&
  err !== null &&
  "name" in err &&
  (err as { name: unknown }).name === "ZodError" &&
  "issues" in err &&
  Array.isArray((err as { issues: unknown }).issues);

const isPrismaKnownError = (err: unknown): err is { readonly code: string; readonly meta?: Record<string, unknown> } =>
  typeof err === "object" &&
  err !== null &&
  "code" in err &&
  typeof (err as { code: unknown }).code === "string" &&
  /^P\d{4}$/.test((err as { code: string }).code);

export const normalizeError = (err: unknown, correlationId: string): NormalizedHttpError => {
  if (isAppError(err)) {
    return {
      statusCode: err.statusCode,
      body: {
        error: {
          code: err.code,
          message: err.message,
          correlationId,
          ...(err.retryable !== undefined ? { retryable: err.retryable } : {}),
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      },
      isInternal: err.statusCode >= 500,
    };
  }

  if (isZodErrorLike(err)) {
    return {
      statusCode: 400,
      body: {
        error: {
          code: "VALIDATION_ERROR",
          message: "Request validation failed.",
          correlationId,
          details: {
            issues: err.issues.map((issue) => ({
              path: issue.path.map(String).join("."),
              message: issue.message,
            })),
          },
        },
      },
      isInternal: false,
    };
  }

  if (err instanceof SyntaxError && "status" in err && (err as { status?: unknown }).status === 400) {
    return {
      statusCode: 400,
      body: {
        error: {
          code: "VALIDATION_ERROR",
          message: "Malformed JSON request body.",
          correlationId,
        },
      },
      isInternal: false,
    };
  }

  if (isPrismaKnownError(err)) {
    if (err.code === "P2002") {
      return {
        statusCode: 409,
        body: {
          error: {
            code: "CONFLICT",
            message: "A record with that unique value already exists.",
            correlationId,
          },
        },
        isInternal: false,
      };
    }
    if (err.code === "P2025") {
      return {
        statusCode: 404,
        body: {
          error: {
            code: "NOT_FOUND",
            message: "Requested resource was not found.",
            correlationId,
          },
        },
        isInternal: false,
      };
    }
    if (err.code === "P2003") {
      return {
        statusCode: 400,
        body: {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid relational reference.",
            correlationId,
          },
        },
        isInternal: false,
      };
    }
  }

  return {
    statusCode: 500,
    body: {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected internal error occurred.",
        correlationId,
      },
    },
    isInternal: true,
  };
};
