import { describe, expect, it } from "vitest";
import { generateOpaqueRefreshToken, hashRefreshToken, signAccessToken, verifyAccessToken } from "./tokens.js";

describe("auth token utilities", () => {
  const secret = "a-very-strong-test-session-secret-with-32-plus-chars";

  it("signs and verifies valid access tokens", () => {
    const now = 1_700_000_000;
    const token = signAccessToken({ userId: "user-1", sessionId: "sess-1" }, secret, 900, now);
    const claims = verifyAccessToken(token, secret, now + 100);
    expect(claims).not.toBeNull();
    expect(claims?.sub).toBe("user-1");
    expect(claims?.sid).toBe("sess-1");
  });

  it("rejects expired or tampered access tokens", () => {
    const now = 1_700_000_000;
    const token = signAccessToken({ userId: "user-1", sessionId: "sess-1" }, secret, 60, now);
    expect(verifyAccessToken(token, secret, now + 61)).toBeNull();
    expect(verifyAccessToken(`${token.slice(0, -2)}aa`, secret, now + 10)).toBeNull();
    expect(verifyAccessToken(token, "wrong-secret-000000000000000000000000", now + 10)).toBeNull();
  });

  it("generates unique opaque refresh tokens and deterministic SHA-256 hashes", () => {
    const t1 = generateOpaqueRefreshToken();
    const t2 = generateOpaqueRefreshToken();
    expect(t1).not.toBe(t2);
    expect(t1.length).toBeGreaterThanOrEqual(40);
    expect(hashRefreshToken(t1)).toBe(hashRefreshToken(t1));
    expect(hashRefreshToken(t1)).toMatch(/^[0-9a-f]{64}$/);
  });
});
