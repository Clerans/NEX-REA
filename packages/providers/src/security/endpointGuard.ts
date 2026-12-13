import { appError, validateExternalUrl, type DnsResolver } from "@nexvision/shared";
import type { ProviderDispatchCredentials, ProviderSlug } from "../contracts.js";

export interface ProviderEndpointPolicy {
  readonly defaultBaseUrl: string;
  readonly allowCustomBaseUrl: boolean;
  readonly allowHttp: boolean;
  readonly allowLocalhost: boolean;
  readonly requiresApiKey: boolean;
}

export const PROVIDER_ENDPOINT_POLICIES: Record<ProviderSlug, ProviderEndpointPolicy> = {
  openai: {
    defaultBaseUrl: "https://api.openai.com/v1",
    allowCustomBaseUrl: true,
    allowHttp: false,
    allowLocalhost: false,
    requiresApiKey: true,
  },
  anthropic: {
    defaultBaseUrl: "https://api.anthropic.com",
    allowCustomBaseUrl: false,
    allowHttp: false,
    allowLocalhost: false,
    requiresApiKey: true,
  },
  gemini: {
    defaultBaseUrl: "https://generativelanguage.googleapis.com",
    allowCustomBaseUrl: false,
    allowHttp: false,
    allowLocalhost: false,
    requiresApiKey: true,
  },
  openrouter: {
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    allowCustomBaseUrl: false,
    allowHttp: false,
    allowLocalhost: false,
    requiresApiKey: true,
  },
  ollama: {
    defaultBaseUrl: "http://127.0.0.1:11434",
    allowCustomBaseUrl: true,
    allowHttp: true,
    allowLocalhost: true,
    requiresApiKey: false,
  },
};

export interface EndpointGuardOptions {
  readonly allowLocalProviderUrls?: boolean;
  readonly dnsResolver?: DnsResolver;
  /** Test-only flag to permit local http://127.0.0.1 mock servers in adapter contract tests. */
  readonly testAllowHttpLocalhost?: boolean;
}

export const validateProviderDispatchCredentials = async (
  credentials: ProviderDispatchCredentials,
  options: EndpointGuardOptions = {},
): Promise<{ readonly baseUrl: string; readonly resolvedIps: readonly string[] }> => {
  const policy = PROVIDER_ENDPOINT_POLICIES[credentials.provider];

  if (policy.requiresApiKey && (!credentials.apiKey || !credentials.apiKey.trim())) {
    throw appError("VALIDATION_ERROR", `Provider '${credentials.provider}' requires an API key.`, 400);
  }

  const targetUrl = (credentials.baseUrl || policy.defaultBaseUrl).trim().replace(/\/+$/, "");
  const normalizedDefault = policy.defaultBaseUrl.replace(/\/+$/, "");

  const isLocalTest = options.testAllowHttpLocalhost === true && targetUrl.startsWith("http://127.0.0.1");
  if (!policy.allowCustomBaseUrl && !isLocalTest && targetUrl !== normalizedDefault) {
    throw appError(
      "SSRF_BLOCKED",
      `Provider '${credentials.provider}' does not allow custom base URLs.`,
      400,
    );
  }

  const allowLocal = isLocalTest || (policy.allowLocalhost && (options.allowLocalProviderUrls ?? true));
  const validated = await validateExternalUrl(targetUrl, {
    allowHttp: isLocalTest || (policy.allowHttp && allowLocal),
    allowLocalhost: allowLocal,
    ...(options.dnsResolver ? { dnsResolver: options.dnsResolver } : {}),
  });

  if (!validated.ok) {
    throw validated.error;
  }

  return {
    baseUrl: targetUrl,
    resolvedIps: validated.value.resolvedAddresses.map((a) => a.address),
  };
};

export const sanitizeProviderErrorMessage = (message: string, apiKey: string | null): string => {
  let clean = message;
  if (apiKey && apiKey.length >= 6) {
    clean = clean.split(apiKey).join("[REDACTED_KEY]");
  }
  return clean.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
};
