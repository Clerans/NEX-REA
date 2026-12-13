import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";

export interface AccessTokenPayload {
  readonly sub: string;
  readonly sid: string;
  readonly iat: number;
  readonly exp: number;
  readonly jti: string;
}

const toBase64Url = (input: string | Buffer): string =>
  Buffer.from(input).toString("base64url");

const fromBase64Url = (input: string): string =>
  Buffer.from(input, "base64url").toString("utf8");

export const signAccessToken = (
  payload: { readonly userId: string; readonly sessionId: string },
  secret: string,
  ttlSeconds: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): string => {
  const header = toBase64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const bodyObj: AccessTokenPayload = {
    sub: payload.userId,
    sid: payload.sessionId,
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
    jti: randomUUID(),
  };
  const body = toBase64Url(JSON.stringify(bodyObj));
  const signingInput = `${header}.${body}`;
  const sig = createHmac("sha256", secret).update(signingInput).digest("base64url");
  return `${signingInput}.${sig}`;
};

export const verifyAccessToken = (
  token: string,
  secret: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): AccessTokenPayload | null => {
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const [headerPart, payloadPart, sigPart] = parts;
  if (!headerPart || !payloadPart || !sigPart) return null;

  const signingInput = `${headerPart}.${payloadPart}`;
  const expectedSig = createHmac("sha256", secret).update(signingInput).digest();
  let actualSig: Buffer;
  try {
    actualSig = Buffer.from(sigPart, "base64url");
  } catch {
    return null;
  }

  if (actualSig.length !== expectedSig.length || !timingSafeEqual(actualSig, expectedSig)) {
    return null;
  }

  try {
    const header = JSON.parse(fromBase64Url(headerPart)) as { alg?: string; typ?: string };
    if (header.alg !== "HS256" || header.typ !== "JWT") return null;

    const claims = JSON.parse(fromBase64Url(payloadPart)) as Partial<AccessTokenPayload>;
    if (
      typeof claims.sub !== "string" ||
      typeof claims.sid !== "string" ||
      typeof claims.iat !== "number" ||
      typeof claims.exp !== "number" ||
      typeof claims.jti !== "string"
    ) {
      return null;
    }

    if (claims.exp <= nowSeconds) {
      return null;
    }
    return claims as AccessTokenPayload;
  } catch {
    return null;
  }
};

export const generateOpaqueRefreshToken = (): string => randomBytes(32).toString("base64url");

export const hashRefreshToken = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");
