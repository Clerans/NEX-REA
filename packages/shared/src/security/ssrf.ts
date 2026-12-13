import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import { appError, err, ok, type Result } from "../result.js";

export type DnsResolver = (hostname: string) => Promise<ReadonlyArray<{ readonly address: string; readonly family: 4 | 6 }>>;

export interface SsrfValidationOptions {
  readonly allowHttp?: boolean;
  readonly allowLocalhost?: boolean;
  readonly allowedPorts?: readonly number[];
  readonly dnsResolver?: DnsResolver;
}

export interface ValidatedUrlResult {
  readonly url: URL;
  readonly hostname: string;
  readonly port: number;
  readonly resolvedAddresses: ReadonlyArray<{ readonly address: string; readonly family: 4 | 6 }>;
}

const defaultDnsResolver: DnsResolver = async (hostname) => {
  const entries = await dnsLookup(hostname, { all: true, verbatim: true });
  return entries.map((e) => ({ address: e.address, family: e.family === 6 ? 6 : 4 }));
};

const ipv4ToUint32 = (ip: string): number | null => {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    value = ((value << 8) | n) >>> 0;
  }
  return value;
};

const inCidr4 = (ipVal: number, base: string, prefixLen: number): boolean => {
  const baseVal = ipv4ToUint32(base);
  if (baseVal === null) return false;
  const mask = prefixLen === 0 ? 0 : (0xffffffff << (32 - prefixLen)) >>> 0;
  return (ipVal & mask) === (baseVal & mask);
};

const expandIpv6 = (rawIp: string): number[] | null => {
  const zoneIndex = rawIp.indexOf("%");
  const ip = zoneIndex >= 0 ? rawIp.slice(0, zoneIndex) : rawIp;
  const lower = ip.toLowerCase();

  // Handle IPv4-embedded suffix like ::ffff:127.0.0.1
  let working = lower;
  const lastColon = working.lastIndexOf(":");
  if (lastColon !== -1 && working.slice(lastColon + 1).includes(".")) {
    const v4 = ipv4ToUint32(working.slice(lastColon + 1));
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = working.split("::");
  if (halves.length > 2) return null;

  const parseGroups = (seg: string): number[] | null => {
    if (!seg) return [];
    const items = seg.split(":");
    const out: number[] = [];
    for (const item of items) {
      if (!/^[0-9a-f]{1,4}$/.test(item)) return null;
      out.push(Number.parseInt(item, 16));
    }
    return out;
  };

  if (halves.length === 1) {
    const groups = parseGroups(halves[0] ?? "");
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseGroups(halves[0] ?? "");
  const right = parseGroups(halves[1] ?? "");
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
};

const isCloudMetadataIp4 = (ipVal: number): boolean => inCidr4(ipVal, "169.254.0.0", 16);

export const isBlockedIpAddress = (address: string, allowLoopback = false): boolean => {
  const normalized = address.replace(/^\[|\]$/g, "");
  const ipVersion = isIP(normalized);

  if (ipVersion === 4) {
    const val = ipv4ToUint32(normalized);
    if (val === null) return true;

    // Cloud metadata is ALWAYS blocked even when localhost/private providers are enabled.
    if (isCloudMetadataIp4(val)) return true;

    const isLoopback = inCidr4(val, "127.0.0.0", 8);
    if (isLoopback && allowLoopback) return false;

    const blockedRanges: ReadonlyArray<readonly [string, number]> = [
      ["0.0.0.0", 8],       // Current network
      ["10.0.0.0", 8],      // RFC 1918 private
      ["100.64.0.0", 10],   // Carrier-grade NAT (RFC 6598)
      ["127.0.0.0", 8],     // Loopback
      ["169.254.0.0", 16],  // Link-local / cloud metadata
      ["172.16.0.0", 12],   // RFC 1918 private
      ["192.0.0.0", 24],    // IETF protocol assignments
      ["192.0.2.0", 24],    // TEST-NET-1
      ["192.168.0.0", 16],  // RFC 1918 private
      ["198.18.0.0", 15],   // Benchmarking
      ["198.51.100.0", 24], // TEST-NET-2
      ["203.0.113.0", 24],  // TEST-NET-3
      ["224.0.0.0", 4],     // Multicast
      ["240.0.0.0", 4],     // Reserved / Broadcast
    ];
    return blockedRanges.some(([base, prefix]) => inCidr4(val, base, prefix));
  }

  if (ipVersion === 6) {
    const groups = expandIpv6(normalized);
    if (!groups) return true;

    // :: (unspecified)
    if (groups.every((g) => g === 0)) return true;
    // ::1 (loopback)
    const isLoopback6 = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
    if (isLoopback6) return !allowLoopback;

    const g0 = groups[0] ?? 0;
    const g1 = groups[1] ?? 0;

    // IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::/96 or 64:ff9b::/96 NAT64
    const isMapped4 =
      groups.slice(0, 5).every((g) => g === 0) && (groups[5] === 0xffff || groups[5] === 0);
    const isNat64 = g0 === 0x0064 && g1 === 0xff9b && groups.slice(2, 6).every((g) => g === 0);
    if (isMapped4 || isNat64) {
      const hi = groups[6] ?? 0;
      const lo = groups[7] ?? 0;
      const v4 = `${(hi >>> 8) & 0xff}.${hi & 0xff}.${(lo >>> 8) & 0xff}.${lo & 0xff}`;
      return isBlockedIpAddress(v4, allowLoopback);
    }

    // 6to4 (2002::/16) embeds IPv4 in groups[1] and groups[2]
    if (g0 === 0x2002) {
      const v4 = `${(g1 >>> 8) & 0xff}.${g1 & 0xff}.${((groups[2] ?? 0) >>> 8) & 0xff}.${(groups[2] ?? 0) & 0xff}`;
      if (isBlockedIpAddress(v4, false)) return true;
    }

    // Teredo (2001:0000::/32)
    if (g0 === 0x2001 && g1 === 0x0000) return true;
    // Documentation (2001:db8::/32)
    if (g0 === 0x2001 && g1 === 0x0db8) return true;
    // Discard-only (0100::/64)
    if (g0 === 0x0100 && groups.slice(1, 4).every((g) => g === 0)) return true;
    // Unique local (fc00::/7)
    if ((g0 & 0xfe00) === 0xfc00) return true;
    // Link-local (fe80::/10)
    if ((g0 & 0xffc0) === 0xfe80) return true;
    // Multicast (ff00::/8)
    if ((g0 & 0xff00) === 0xff00) return true;

    return false;
  }

  return true;
};

export const validateExternalUrl = async (
  rawUrl: string,
  options: SsrfValidationOptions = {},
): Promise<Result<ValidatedUrlResult>> => {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return err(appError("SSRF_BLOCKED", "URL is empty or exceeds maximum length.", 400));
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return err(appError("SSRF_BLOCKED", "Malformed URL.", 400));
  }

  if (parsed.username || parsed.password) {
    return err(appError("SSRF_BLOCKED", "URLs containing embedded credentials are forbidden.", 400));
  }

  const allowHttp = options.allowHttp ?? false;
  if (parsed.protocol !== "https:" && !(allowHttp && parsed.protocol === "http:")) {
    return err(
      appError(
        "SSRF_BLOCKED",
        `Protocol '${parsed.protocol}' is not permitted.`,
        400,
      ),
    );
  }

  const defaultPort = parsed.protocol === "https:" ? 443 : 80;
  const port = parsed.port ? Number(parsed.port) : defaultPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return err(appError("SSRF_BLOCKED", "Invalid URL port.", 400));
  }
  if (options.allowedPorts && !options.allowedPorts.includes(port)) {
    return err(appError("SSRF_BLOCKED", `Port ${port} is not in the allowed port list.`, 400));
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!hostname) {
    return err(appError("SSRF_BLOCKED", "Missing URL hostname.", 400));
  }

  const allowLocalhost = options.allowLocalhost ?? false;
  if (!allowLocalhost && (hostname === "localhost" || hostname.endsWith(".localhost") || hostname.endsWith(".local") || hostname.endsWith(".internal"))) {
    return err(appError("SSRF_BLOCKED", `Hostname '${hostname}' is blocked by SSRF policy.`, 400));
  }

  // Literal IP check first
  if (isIP(hostname) !== 0) {
    if (isBlockedIpAddress(hostname, allowLocalhost)) {
      return err(appError("SSRF_BLOCKED", `IP address '${hostname}' is blocked by SSRF policy.`, 400));
    }
    const family: 4 | 6 = isIP(hostname) === 6 ? 6 : 4;
    return ok({
      url: parsed,
      hostname,
      port,
      resolvedAddresses: [{ address: hostname, family }],
    });
  }

  const resolver = options.dnsResolver ?? defaultDnsResolver;
  let resolved: ReadonlyArray<{ readonly address: string; readonly family: 4 | 6 }>;
  try {
    resolved = await resolver(hostname);
  } catch {
    return err(appError("SSRF_BLOCKED", `DNS resolution failed for '${hostname}'.`, 400));
  }

  if (resolved.length === 0) {
    return err(appError("SSRF_BLOCKED", `DNS returned no addresses for '${hostname}'.`, 400));
  }

  for (const entry of resolved) {
    if (isBlockedIpAddress(entry.address, allowLocalhost)) {
      return err(
        appError(
          "SSRF_BLOCKED",
          `Resolved IP address '${entry.address}' for '${hostname}' is blocked by SSRF policy.`,
          400,
        ),
      );
    }
  }

  return ok({
    url: parsed,
    hostname,
    port,
    resolvedAddresses: resolved,
  });
};

export interface SafeFetchOptions extends SsrfValidationOptions {
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
  readonly timeoutMs?: number;
  readonly maxResponseBytes?: number;
  readonly maxRedirects?: number;
}

export interface SafeFetchResponse {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: Buffer;
  readonly finalUrl: string;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export const safeFetchWithSsrf = async (
  rawUrl: string,
  options: SafeFetchOptions = {},
): Promise<Result<SafeFetchResponse>> => {
  const maxRedirects = options.maxRedirects ?? 3;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxResponseBytes = options.maxResponseBytes ?? 2 * 1024 * 1024;
  let currentUrl = rawUrl;
  let method = options.method ?? "GET";
  let body = options.body;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const validated = await validateExternalUrl(currentUrl, options);
    if (!validated.ok) return validated;

    const target = validated.value;
    const pinned = target.resolvedAddresses[0];
    if (!pinned) {
      return err(appError("SSRF_BLOCKED", "No resolved IP available for request.", 400));
    }

    const singleHopResult = await executePinnedRequest(
      target.url,
      pinned,
      method,
      options.headers ?? {},
      body,
      timeoutMs,
      maxResponseBytes,
    );
    if (!singleHopResult.ok) return singleHopResult;

    const response = singleHopResult.value;
    if (REDIRECT_STATUSES.has(response.status)) {
      const locationHeader = response.headers["location"];
      const location = Array.isArray(locationHeader) ? locationHeader[0] : locationHeader;
      if (!location) {
        return err(appError("SSRF_BLOCKED", "Redirect response missing Location header.", 502));
      }
      if (hop === maxRedirects) {
        return err(appError("SSRF_BLOCKED", "Exceeded maximum SSRF-validated redirects.", 502));
      }
      currentUrl = new URL(location, target.url).toString();
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
      }
      continue;
    }

    return ok(response);
  }

  return err(appError("SSRF_BLOCKED", "Exceeded maximum redirects.", 502));
};

const executePinnedRequest = (
  url: URL,
  pinned: { readonly address: string; readonly family: 4 | 6 },
  method: string,
  headers: Record<string, string>,
  body: string | undefined,
  timeoutMs: number,
  maxResponseBytes: number,
): Promise<Result<SafeFetchResponse>> =>
  new Promise((resolve) => {
    const isHttps = url.protocol === "https:";
    const transport = isHttps ? https : http;
    let settled = false;

    const finish = (result: Result<SafeFetchResponse>) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const req = transport.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port ? Number(url.port) : isHttps ? 443 : 80,
        path: `${url.pathname}${url.search}`,
        method,
        headers,
        timeout: timeoutMs,
        // Pin DNS resolution directly to the validated IP to defeat DNS rebinding (TOCTOU).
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
      (res) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;

        res.on("data", (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > maxResponseBytes) {
            req.destroy();
            finish(
              err(
                appError(
                  "PROVIDER_ERROR",
                  `Response exceeded maximum allowed size of ${maxResponseBytes} bytes.`,
                  502,
                ),
              ),
            );
            return;
          }
          chunks.push(chunk);
        });

        res.on("end", () => {
          finish(
            ok({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
              finalUrl: url.toString(),
            }),
          );
        });

        res.on("error", (error) => {
          finish(err(appError("PROVIDER_ERROR", `Response stream failed: ${error.message}`, 502)));
        });
      },
    );

    req.on("timeout", () => {
      req.destroy();
      finish(err(appError("PROVIDER_TIMEOUT", `Upstream request timed out after ${timeoutMs}ms.`, 504, { retryable: true })));
    });

    req.on("error", (error) => {
      finish(err(appError("PROVIDER_ERROR", `Upstream request failed: ${error.message}`, 502)));
    });

    if (body !== undefined) {
      req.write(body);
    }
    req.end();
  });
