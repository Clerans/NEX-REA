import { appError, type AppError } from "@nexvision/shared";
import type { ProviderSlug } from "./contracts.js";
import { sanitizeProviderErrorMessage } from "./security/endpointGuard.js";

export const normalizeProviderError = (
  provider: ProviderSlug,
  err: unknown,
  apiKey: string | null,
): AppError => {
  if (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    "statusCode" in err &&
    typeof (err as AppError).statusCode === "number"
  ) {
    return err as AppError;
  }

  if (err instanceof Error && err.name === "AbortError") {
    return appError("PROVIDER_TIMEOUT", `${provider} request was aborted or timed out.`, 504, {
      retryable: true,
    });
  }

  const anyErr = err as { status?: number; statusCode?: number; message?: string; code?: string } | null;
  const status = anyErr?.status ?? anyErr?.statusCode;
  const rawMessage = anyErr?.message ?? (err instanceof Error ? err.message : "Provider request failed.");
  const message = sanitizeProviderErrorMessage(rawMessage, apiKey);

  if (status === 401 || status === 403) {
    return appError("UNAUTHORIZED", `${provider} authentication failed: ${message}`, 401, {
      retryable: false,
      details: { provider, upstreamStatus: status },
    });
  }

  if (status === 400 || status === 404 || status === 422) {
    return appError("PROVIDER_ERROR", `${provider} rejected request: ${message}`, 400, {
      retryable: false,
      details: { provider, upstreamStatus: status },
    });
  }

  if (status === 408 || status === 504 || anyErr?.code === "ETIMEDOUT") {
    return appError("PROVIDER_TIMEOUT", `${provider} timed out: ${message}`, 504, {
      retryable: true,
      details: { provider, upstreamStatus: status ?? 504 },
    });
  }

  if (status === 429 || (typeof status === "number" && status >= 500)) {
    return appError("PROVIDER_ERROR", `${provider} upstream transient error: ${message}`, 502, {
      retryable: true,
      details: { provider, upstreamStatus: status },
    });
  }

  return appError("PROVIDER_ERROR", `${provider} error: ${message}`, 502, {
    retryable: true,
    details: { provider },
  });
};

export const safeJsonParseObject = (raw: string): Record<string, unknown> => {
  if (!raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { value: parsed };
  } catch {
    return { _raw: raw };
  }
};
