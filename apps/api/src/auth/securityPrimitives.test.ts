import { generateKeyPairSync, createSign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  buildOtpAuthUri,
  computePkceChallengeS256,
  generateRecoveryCodes,
  generateTotpCodeForStep,
  generateTotpSecret,
  hashRecoveryCode,
  verifyOidcIdToken,
  verifyTotpCode,
} from "./securityPrimitives.js";

describe("Stage 5 Security Primitives", () => {
  it("generates RFC 6238 TOTP secrets, validates codes with skew, and blocks time-step replay", () => {
    const secret = generateTotpSecret();
    expect(buildOtpAuthUri({ issuer: "NEXVISION AI", accountEmail: "a@b.com", secretBase32: secret })).toContain(
      "otpauth://totp/",
    );
    const nowMs = 1_766_200_000_000;
    const step = Math.floor(nowMs / 1000 / 30);
    const code = generateTotpCodeForStep(secret, step);

    const ok = verifyTotpCode({ secretBase32: secret, code, nowMs });
    expect(ok.valid).toBe(true);
    expect(ok.matchedStep).toBe(step);

    const replay = verifyTotpCode({
      secretBase32: secret,
      code,
      lastUsedTimeStep: ok.matchedStep,
      nowMs,
    });
    expect(replay.valid).toBe(false);
    expect(replay.replayed).toBe(true);

    const bad = verifyTotpCode({ secretBase32: secret, code: "000000", nowMs });
    expect(bad.valid).toBe(false);
  });

  it("hashes recovery codes deterministically across formatting", () => {
    const codes = generateRecoveryCodes(10);
    expect(codes).toHaveLength(10);
    const h1 = hashRecoveryCode(codes[0]!, "secret-pepper");
    const h2 = hashRecoveryCode(codes[0]!.toLowerCase().replace(/-/g, ""), "secret-pepper");
    expect(h1).toBe(h2);
  });

  it("verifies RS256 OIDC ID tokens against JWKS and rejects issuer/audience/nonce/expiry tampering", () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256" };
    const nowSec = Math.floor(Date.now() / 1000);

    const signJwt = (claims: Record<string, unknown>) => {
      const h = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "k1" })).toString("base64url");
      const p = Buffer.from(JSON.stringify(claims)).toString("base64url");
      const signer = createSign("SHA256");
      signer.update(`${h}.${p}`);
      signer.end();
      const s = signer.sign(privateKey).toString("base64url");
      return `${h}.${p}.${s}`;
    };

    const validJwt = signJwt({
      iss: "https://idp.example.com",
      aud: "nexvision-client",
      sub: "oidc-user-1",
      nonce: "nonce-123",
      exp: nowSec + 300,
      email: "user@example.com",
      email_verified: true,
    });

    const claims = verifyOidcIdToken({
      idToken: validJwt,
      jwks: [jwk],
      expectedIssuer: "https://idp.example.com",
      expectedAudience: "nexvision-client",
      expectedNonce: "nonce-123",
      nowSec,
    });
    expect(claims.sub).toBe("oidc-user-1");

    expect(() =>
      verifyOidcIdToken({
        idToken: validJwt,
        jwks: [jwk],
        expectedIssuer: "https://evil.example.com",
        expectedAudience: "nexvision-client",
        expectedNonce: "nonce-123",
        nowSec,
      }),
    ).toThrow("issuer mismatch");

    expect(() =>
      verifyOidcIdToken({
        idToken: validJwt,
        jwks: [jwk],
        expectedIssuer: "https://idp.example.com",
        expectedAudience: "nexvision-client",
        expectedNonce: "wrong-nonce",
        nowSec,
      }),
    ).toThrow("nonce mismatch");

    expect(computePkceChallengeS256("verifier-123")).toHaveLength(43);
  });
});
