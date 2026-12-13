import http from "node:http";
import https from "node:https";
import { Readable } from "node:stream";
import { appError } from "../result.js";
import { validateExternalUrl, type DnsResolver } from "./ssrf.js";

export interface SsrfFetchPolicy {
  readonly allowHttp?: boolean;
  readonly allowLocalhost?: boolean;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly maxRedirects?: number;
  readonly dnsResolver?: DnsResolver;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_MAX_STREAM_BYTES = 32 * 1024 * 1024; // 32 MiB

type FetchInput = Parameters<typeof fetch>[0];
type FetchInit = NonNullable<Parameters<typeof fetch>[1]>;
type FetchHeadersInit = NonNullable<FetchInit["headers"]>;
type FetchBodyInit = FetchInit["body"];

const normalizeHeadersToRecord = (headersInit: FetchHeadersInit | undefined): Record<string, string> => {
  const out: Record<string, string> = {};
  if (!headersInit) return out;
  const headers = new Headers(headersInit);
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
};

const readBodyBuffer = async (body: FetchBodyInit | undefined): Promise<Buffer | undefined> => {
  if (body === null || body === undefined) return undefined;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), "utf8");
  // Fallback for ReadableStream or Blob
  const res = new Response(body);
  return Buffer.from(await res.arrayBuffer());
};

/**
 * Web-Fetch-compatible implementation backed by Node http/https with:
 * - pre-connect SSRF DNS + IP validation
 * - IP-pinned socket lookup (prevents DNS rebinding TOCTOU)
 * - per-hop redirect validation
 * - timeout & AbortSignal enforcement
 * - cumulative streamed response byte caps
 */
export const createSsrfSafeFetch = (policy: SsrfFetchPolicy = {}): typeof fetch => {
  const maxRedirects = policy.maxRedirects ?? 3;
  const timeoutMs = policy.timeoutMs ?? 60_000;
  const maxResponseBytes = policy.maxResponseBytes ?? DEFAULT_MAX_STREAM_BYTES;

  return async (input: FetchInput, init?: FetchInit): Promise<Response> => {
    const reqObj = input instanceof Request ? input : null;
    let currentUrl =
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    let method = (init?.method ?? reqObj?.method ?? "GET").toUpperCase();
    const headers = normalizeHeadersToRecord(init?.headers ?? reqObj?.headers);
    let bodyBuf = await readBodyBuffer(init?.body ?? (reqObj ? await reqObj.clone().arrayBuffer() : undefined));
    const signal = init?.signal ?? reqObj?.signal ?? undefined;

    for (let hop = 0; hop <= maxRedirects; hop++) {
      if (signal?.aborted) {
        const abortErr = new Error("The operation was aborted");
        abortErr.name = "AbortError";
        throw abortErr;
      }

      const validated = await validateExternalUrl(currentUrl, {
        ...(policy.allowHttp !== undefined ? { allowHttp: policy.allowHttp } : {}),
        ...(policy.allowLocalhost !== undefined ? { allowLocalhost: policy.allowLocalhost } : {}),
        ...(policy.dnsResolver !== undefined ? { dnsResolver: policy.dnsResolver } : {}),
      });

      if (!validated.ok) {
        throw validated.error;
      }

      const target = validated.value;
      const pinned = target.resolvedAddresses[0];
      if (!pinned) {
        throw appError("SSRF_BLOCKED", "No validated IP address resolved.", 400);
      }

      const res = await openPinnedStreamResponse({
        url: target.url,
        pinned,
        method,
        headers,
        body: bodyBuf,
        timeoutMs,
        maxResponseBytes,
        ...(signal ? { signal } : {}),
      });

      if (REDIRECT_STATUSES.has(res.status)) {
        const loc = res.headers.get("location");
        await res.body?.cancel();
        if (!loc) {
          throw appError("SSRF_BLOCKED", "Redirect response missing Location header.", 502);
        }
        if (hop === maxRedirects) {
          throw appError("SSRF_BLOCKED", "Exceeded maximum SSRF-validated redirects.", 502);
        }
        currentUrl = new URL(loc, target.url).toString();
        if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
          method = "GET";
          bodyBuf = undefined;
          delete headers["content-length"];
          delete headers["Content-Length"];
        }
        continue;
      }

      return res;
    }

    throw appError("SSRF_BLOCKED", "Exceeded maximum redirects.", 502);
  };
};

const openPinnedStreamResponse = (params: {
  readonly url: URL;
  readonly pinned: { readonly address: string; readonly family: 4 | 6 };
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: Buffer | undefined;
  readonly timeoutMs: number;
  readonly maxResponseBytes: number;
  readonly signal?: AbortSignal;
}): Promise<Response> =>
  new Promise((resolve, reject) => {
    const { url, pinned, method, headers, body, timeoutMs, maxResponseBytes, signal } = params;
    const isHttps = url.protocol === "https:";
    const transport = isHttps ? https : http;
    let settled = false;

    const cleanHeaders: Record<string, string> = { ...headers };
    if (body !== undefined && cleanHeaders["content-length"] === undefined && cleanHeaders["Content-Length"] === undefined) {
      cleanHeaders["content-length"] = String(body.byteLength);
    }

    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port ? Number(url.port) : isHttps ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method,
        headers: cleanHeaders,
        timeout: timeoutMs,
        lookup: (_hostname, opts, cb) => {
          if (typeof opts === "object" && opts !== null && opts.all) {
            (cb as (err: NodeJS.ErrnoException | null, addresses: Array<{ address: string; family: number }>) => void)(
              null,
              [{ address: pinned.address, family: pinned.family }],
            );
            return;
          }
          cb(null, pinned.address, pinned.family);
        },
        ...(isHttps ? { servername: url.hostname } : {}),
      },
      (incoming) => {
        if (settled) return;
        settled = true;

        const respHeaders = new Headers();
        for (const [key, val] of Object.entries(incoming.headers)) {
          if (val === undefined) continue;
          if (Array.isArray(val)) {
            for (const item of val) respHeaders.append(key, item);
          } else {
            respHeaders.set(key, val);
          }
        }

        let totalBytes = 0;
        const webStream = new ReadableStream<Uint8Array>({
          start(controller) {
            incoming.on("data", (chunk: Buffer) => {
              totalBytes += chunk.byteLength;
              if (totalBytes > maxResponseBytes) {
                const sizeErr = appError(
                  "PROVIDER_ERROR",
                  `Provider response exceeded ${maxResponseBytes} byte limit.`,
                  502,
                );
                req.destroy();
                incoming.destroy();
                controller.error(sizeErr);
                return;
              }
              controller.enqueue(new Uint8Array(chunk));
            });

            incoming.on("end", () => {
              controller.close();
            });

            incoming.on("error", (err) => {
              controller.error(err);
            });
          },
          cancel() {
            req.destroy();
            incoming.destroy();
          },
        });

        const status = incoming.statusCode ?? 502;
        // Statuses 204, 205, 304 cannot have a body in Undici Response constructor
        const nullBodyStatus = status === 204 || status === 205 || status === 304;
        if (nullBodyStatus) {
          void webStream.cancel();
        }
        resolve(
          new Response(nullBodyStatus ? null : (webStream as unknown as Readable), {
            status,
            statusText: incoming.statusMessage ?? "",
            headers: respHeaders,
          }),
        );
      },
    );

    const onAbort = () => {
      req.destroy();
      if (!settled) {
        settled = true;
        const abortErr = new Error("The operation was aborted");
        abortErr.name = "AbortError";
        reject(abortErr);
      }
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      req.on("close", () => signal.removeEventListener("abort", onAbort));
    }

    req.on("timeout", () => {
      req.destroy();
      if (!settled) {
        settled = true;
        reject(appError("PROVIDER_TIMEOUT", `Upstream request timed out after ${timeoutMs}ms.`, 504, { retryable: true }));
      }
    });

    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
