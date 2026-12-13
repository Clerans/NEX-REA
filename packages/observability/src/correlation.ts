import { randomUUID } from "node:crypto";

const SAFE_CORRELATION_ID_RE = /^[A-Za-z0-9._-]{8,128}$/;

export const resolveCorrelationId = (rawHeader: string | string[] | undefined): string => {
  const candidate = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
  if (candidate && SAFE_CORRELATION_ID_RE.test(candidate.trim())) {
    return candidate.trim();
  }
  return randomUUID();
};
