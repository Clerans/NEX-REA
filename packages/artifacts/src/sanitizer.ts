import type { ArtifactKind } from "./types.js";

const validationError = (message: string) => ({
  code: "VALIDATION_ERROR" as const,
  message,
  statusCode: 400,
});

export const MAX_ARTIFACT_BYTES = 512 * 1024;
export const MAX_SANDBOX_OUTPUT_BYTES = 1024 * 1024; // 1 MiB rendered HTML cap

export const utf8ByteLength = (str: string): number => new TextEncoder().encode(str).byteLength;

export const escapeHtml = (input: string): string =>
  input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

export const sanitizeUntrustedMarkup = (raw: string): string => {
  let out = raw;
  // Strip executable or embedding tags completely
  out = out.replace(/<script\b[\s\S]*?>[\s\S]*?<\/script>/gi, "");
  out = out.replace(/<\/?(?:iframe|object|embed|applet|frame|frameset|meta|base|form|input|button)\b[^>]*>/gi, "");
  // Strip inline event handlers (onclick=, onerror=, onload=, etc.)
  out = out.replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");
  // Strip javascript:, vbscript:, data:text/html URIs in href/src/xlink:href
  out = out.replace(
    /((?:href|src|xlink:href)\s*=\s*)(["'])\s*(?:javascript:|vbscript:|data:text\/html)[^"']*\2/gi,
    '$1$2about:blank$2',
  );
  return out;
};

export const validateArtifactPayload = (params: {
  readonly kind: ArtifactKind;
  readonly title: string;
  readonly content: string;
  readonly language?: string | null;
}): void => {
  if (!params.title.trim()) {
    throw validationError("Artifact title is required.");
  }
  const bytes = utf8ByteLength(params.content);
  if (bytes === 0) {
    throw validationError("Artifact content cannot be empty.");
  }
  if (bytes > MAX_ARTIFACT_BYTES) {
    throw validationError(
      `Artifact exceeds maximum allowed size (${MAX_ARTIFACT_BYTES} bytes).`,
    );
  }
  if (params.content.includes("\u0000")) {
    throw validationError("Artifact content contains invalid null bytes.");
  }
  if (params.kind === "DATA" && params.language?.toLowerCase() === "json") {
    try {
      JSON.parse(params.content);
    } catch {
      throw validationError("JSON artifact content is not valid JSON.");
    }
  }
};
