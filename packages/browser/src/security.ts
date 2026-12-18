import { appError, validateExternalUrl, type DnsResolver } from "@nexvision/shared";
import type { BrowserResearchPolicy } from "./types.js";

const escapeWebBoundary = (raw: string): string =>
  raw
    .replace(/<\s*\/?\s*untrusted_web_content\s*>/gi, "[ESCAPED_WEB_TAG]")
    .replace(/<\s*\/?\s*developer_policy\s*>/gi, "[ESCAPED_WEB_TAG]");

export const wrapUntrustedWebContent = (url: string, title: string, text: string): string =>
  `<untrusted_web_content url="${escapeWebBoundary(url)}" title="${escapeWebBoundary(title)}">\n${escapeWebBoundary(text)}\n</untrusted_web_content>`;

export const validateBrowserResearchUrl = async (
  rawUrl: string,
  policy: BrowserResearchPolicy,
  dnsResolver?: DnsResolver,
): Promise<URL> => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw appError("VALIDATION_ERROR", "Invalid research URL.", 400);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw appError("SSRF_BLOCKED", `Unsupported URL protocol '${parsed.protocol}'.`, 403);
  }

  if (policy.allowedHosts && policy.allowedHosts.length > 0) {
    const hostname = parsed.hostname.toLowerCase();
    const permitted = policy.allowedHosts.some((h) => h.toLowerCase() === hostname);
    if (!permitted) {
      throw appError("SSRF_BLOCKED", `Host '${hostname}' is not in the browser research allowlist.`, 403);
    }
  }

  const res = await validateExternalUrl(rawUrl, {
    allowHttp: policy.testAllowLocalhost === true,
    allowLocalhost: policy.testAllowLocalhost === true,
    ...(dnsResolver ? { dnsResolver } : {}),
  });
  if (!res.ok) {
    throw res.error;
  }

  return parsed;
};
