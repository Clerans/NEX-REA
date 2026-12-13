import { cn } from "./utils";

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly correlationId?: string;
  public readonly details?: unknown;

  constructor(params: {
    status: number;
    code: string;
    message: string;
    correlationId?: string;
    details?: unknown;
  }) {
    super(params.message);
    this.name = "ApiError";
    this.status = params.status;
    this.code = params.code;
    if (params.correlationId !== undefined) this.correlationId = params.correlationId;
    if (params.details !== undefined) this.details = params.details;
  }
}

let inFlightRefresh: Promise<boolean> | null = null;
let onSessionExpiredCallback: (() => void) | null = null;

export const setOnSessionExpired = (cb: (() => void) | null): void => {
  onSessionExpiredCallback = cb;
};

export const refreshSessionOnce = async (): Promise<boolean> => {
  if (inFlightRefresh) return inFlightRefresh;
  inFlightRefresh = (async () => {
    try {
      const res = await fetch("/api/v1/auth/refresh", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (!res.ok) {
        onSessionExpiredCallback?.();
        return false;
      }
      return true;
    } catch {
      return false;
    } finally {
      inFlightRefresh = null;
    }
  })();
  return inFlightRefresh;
};

interface ErrorEnvelope {
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
    readonly correlationId?: string;
    readonly details?: unknown;
  };
}

const parseErrorResponse = async (res: Response): Promise<ApiError> => {
  let payload: ErrorEnvelope | null = null;
  try {
    payload = (await res.json()) as ErrorEnvelope;
  } catch {
    payload = null;
  }
  return new ApiError({
    status: res.status,
    code: payload?.error?.code ?? `HTTP_${res.status}`,
    message: payload?.error?.message ?? res.statusText ?? "Request failed",
    correlationId: payload?.error?.correlationId,
    details: payload?.error?.details,
  });
};

export interface ApiRequestOptions extends Omit<RequestInit, "body"> {
  readonly body?: unknown;
  readonly skipAuthRefresh?: boolean;
}

export async function apiFetch<T>(path: string, options: ApiRequestOptions = {}): Promise<T> {
  const { body, headers, skipAuthRefresh = false, ...rest } = options;

  const exec = (): Promise<Response> =>
    fetch(path, {
      ...rest,
      credentials: "include",
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  let res = await exec();

  if (
    res.status === 401 &&
    !skipAuthRefresh &&
    !path.includes("/auth/login") &&
    !path.includes("/auth/register") &&
    !path.includes("/auth/refresh")
  ) {
    const refreshed = await refreshSessionOnce();
    if (refreshed) {
      res = await exec();
    }
  }

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}

export const apiUploadDocument = async <T>(params: {
  readonly workspaceId: string;
  readonly file: File;
  readonly projectId?: string;
  readonly onProgress?: (percent: number) => void;
}): Promise<T> => {
  const sendXhr = (): Promise<{ status: number; responseText: string }> =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `/api/v1/workspaces/${params.workspaceId}/documents`);
      xhr.withCredentials = true;

      xhr.upload.onprogress = (evt) => {
        if (evt.lengthComputable && params.onProgress) {
          params.onProgress(Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
        }
      };

      xhr.onload = () => resolve({ status: xhr.status, responseText: xhr.responseText });
      xhr.onerror = () => reject(new ApiError({ status: 0, code: "NETWORK_ERROR", message: "Upload failed." }));

      const form = new FormData();
      if (params.projectId) {
        form.append("projectId", params.projectId);
      }
      form.append("file", params.file);
      xhr.send(form);
    });

  let result = await sendXhr();
  if (result.status === 401) {
    const ok = await refreshSessionOnce();
    if (ok) {
      result = await sendXhr();
    }
  }

  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = JSON.parse(result.responseText) as Record<string, unknown>;
  } catch {
    parsed = null;
  }

  if (result.status < 200 || result.status >= 300) {
    const err = parsed?.error as { code?: string; message?: string; correlationId?: string } | undefined;
    throw new ApiError({
      status: result.status,
      code: err?.code ?? `HTTP_${result.status}`,
      message: err?.message ?? "Document upload failed.",
      correlationId: err?.correlationId,
    });
  }

  return parsed as T;
};

export { cn };
