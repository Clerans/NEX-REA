import {
  createHash,
  createHmac,
  createPublicKey,
  createVerify,
  randomBytes,
  timingSafeEqual,
  type JsonWebKey,
} from "node:crypto";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export const encodeBase32 = (buf: Buffer): string => {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31]!;
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31]!;
  }
  return output;
};

export const decodeBase32 = (input: string): Buffer => {
  const clean = input.toUpperCase().replace(/=+$/g, "").replace(/\s+/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) {
      throw new Error("Invalid Base32 TOTP secret.");
    }
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
};

export const generateTotpSecret = (): string => encodeBase32(randomBytes(20));

export const buildOtpAuthUri = (params: {
  readonly issuer: string;
  readonly accountEmail: string;
  readonly secretBase32: string;
}): string => {
  const label = encodeURIComponent(`${params.issuer}:${params.accountEmail}`);
  const issuerEnc = encodeURIComponent(params.issuer);
  return `otpauth://totp/${label}?secret=${params.secretBase32}&issuer=${issuerEnc}&algorithm=SHA1&digits=6&period=30`;
};

export const generateTotpCodeForStep = (secretBase32: string, timeStep: number): string => {
  const key = decodeBase32(secretBase32);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(timeStep));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary =
    ((hmac[offset]! & 0x7f) << 24) |
    ((hmac[offset + 1]! & 0xff) << 16) |
    ((hmac[offset + 2]! & 0xff) << 8) |
    (hmac[offset + 3]! & 0xff);
  return String(binary % 1_000_000).padStart(6, "0");
};

/**
 * Verifies an RFC 6238 6-digit TOTP code with +-1 step skew tolerance (90s window)
 * and prevents reuse of previously accepted time steps.
 */
export const verifyTotpCode = (params: {
  readonly secretBase32: string;
  readonly code: string;
  readonly lastUsedTimeStep?: number | null;
  readonly nowMs?: number;
  readonly windowSteps?: number;
}): { readonly valid: boolean; readonly matchedStep: number | null; readonly replayed: boolean } => {
  const normalized = params.code.replace(/\s+/g, "");
  if (!/^\d{6}$/.test(normalized)) {
    return { valid: false, matchedStep: null, replayed: false };
  }
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const currentStep = Math.floor(nowSec / 30);
  const window = params.windowSteps ?? 1;
  const codeBuf = Buffer.from(normalized, "utf8");

  for (let delta = -window; delta <= window; delta++) {
    const step = currentStep + delta;
    const expected = Buffer.from(generateTotpCodeForStep(params.secretBase32, step), "utf8");
    if (expected.length === codeBuf.length && timingSafeEqual(expected, codeBuf)) {
      if (
        params.lastUsedTimeStep !== undefined &&
        params.lastUsedTimeStep !== null &&
        step <= params.lastUsedTimeStep
      ) {
        return { valid: false, matchedStep: step, replayed: true };
      }
      return { valid: true, matchedStep: step, replayed: false };
    }
  }
  return { valid: false, matchedStep: null, replayed: false };
};

export const generateRecoveryCodes = (count = 10): readonly string[] => {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // unambiguous Crockford-like alphabet
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = randomBytes(12);
    let raw = "";
    for (let j = 0; j < 12; j++) {
      raw += chars[bytes[j]! % chars.length]!;
    }
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`);
  }
  return codes;
};

export const normalizeRecoveryCode = (code: string): string =>
  code.toUpperCase().replace(/[^A-Z0-9]/g, "");

export const hashRecoveryCode = (code: string, hmacKey: string): string =>
  createHmac("sha256", hmacKey).update(normalizeRecoveryCode(code)).digest("hex");

export const generateSecurityToken = (): string => randomBytes(32).toString("base64url");

export const hashSecurityToken = (token: string): string =>
  createHash("sha256").update(token).digest("hex");

export const constantTimeHexEqual = (aHex: string, bHex: string): boolean => {
  const a = Buffer.from(aHex, "hex");
  const b = Buffer.from(bHex, "hex");
  if (a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(a, b);
};

export const parseUserAgentSummary = (
  ua: string | null | undefined,
): { readonly browser: string; readonly os: string; readonly deviceType: string } => {
  const raw = ua ?? "";
  let browser = "Unknown";
  if (/Edg\//i.test(raw)) browser = "Edge";
  else if (/Chrome\//i.test(raw)) browser = "Chrome";
  else if (/Firefox\//i.test(raw)) browser = "Firefox";
  else if (/Safari\//i.test(raw)) browser = "Safari";
  else if (/curl|node|supertest/i.test(raw)) browser = "API Client";

  let os = "Unknown";
  if (/Windows/i.test(raw)) os = "Windows";
  else if (/Mac OS X|Macintosh/i.test(raw)) os = "macOS";
  else if (/Android/i.test(raw)) os = "Android";
  else if (/iPhone|iPad/i.test(raw)) os = "iOS";
  else if (/Linux/i.test(raw)) os = "Linux";

  const deviceType = /Mobile|Android|iPhone/i.test(raw) ? "mobile" : "desktop";
  return { browser, os, deviceType };
};

export const computePkceChallengeS256 = (codeVerifier: string): string =>
  createHash("sha256").update(codeVerifier).digest("base64url");

export interface VerifiedOidcClaims {
  readonly sub: string;
  readonly iss: string;
  readonly aud: string | readonly string[];
  readonly exp: number;
  readonly nonce?: string;
  readonly email?: string;
  readonly email_verified?: boolean;
  readonly name?: string;
}

/**
 * Verifies an OIDC JWT ID token signature against a JWKS key set (RS256/ES256),
 * validating iss, aud, exp, and nonce strictly.
 */
export const verifyOidcIdToken = (params: {
  readonly idToken: string;
  readonly jwks: readonly (JsonWebKey & { readonly kid?: string; readonly alg?: string })[];
  readonly expectedIssuer: string;
  readonly expectedAudience: string;
  readonly expectedNonce: string;
  readonly nowSec?: number;
}): VerifiedOidcClaims => {
  const parts = params.idToken.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed OIDC ID token.");
  }
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8")) as {
    alg?: string;
    kid?: string;
  };
  const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as Record<
    string,
    unknown
  >;

  if (header.alg !== "RS256" && header.alg !== "ES256") {
    throw new Error(`Unsupported OIDC ID token algorithm '${String(header.alg)}'.`);
  }

  const jwk = params.jwks.find((k) => !header.kid || k.kid === header.kid);
  if (!jwk) {
    throw new Error("No matching JWKS key found for ID token.");
  }

  const publicKey = createPublicKey({ key: jwk, format: "jwk" });
  const verifier = createVerify("SHA256");
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();
  const sigBuf = Buffer.from(sigB64, "base64url");
  if (!verifier.verify(publicKey, sigBuf)) {
    throw new Error("Invalid OIDC ID token signature.");
  }

  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  if (payload.iss !== params.expectedIssuer) {
    throw new Error("OIDC ID token issuer mismatch.");
  }
  const audMatch = Array.isArray(payload.aud)
    ? payload.aud.includes(params.expectedAudience)
    : payload.aud === params.expectedAudience;
  if (!audMatch) {
    throw new Error("OIDC ID token audience mismatch.");
  }
  if (typeof payload.exp !== "number" || payload.exp <= nowSec) {
    throw new Error("OIDC ID token is expired.");
  }
  if (payload.nonce !== params.expectedNonce) {
    throw new Error("OIDC ID token nonce mismatch.");
  }
  if (typeof payload.sub !== "string" || !payload.sub) {
    throw new Error("OIDC ID token missing subject.");
  }

  return payload as unknown as VerifiedOidcClaims;
};
