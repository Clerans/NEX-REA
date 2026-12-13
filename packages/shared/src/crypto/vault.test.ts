import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  EnvelopeVault,
  LocalMasterKeyKmsProvider,
  maskSecret,
  parseMasterKeyHex,
} from "./vault.js";

describe("EnvelopeVault (AES-256-GCM)", () => {
  const keyV1 = randomBytes(32);
  const keyV2 = randomBytes(32);

  it("encrypts with unique nonces and decrypts with matching context", async () => {
    const kms = new LocalMasterKeyKmsProvider({
      activeKeyVersion: 1,
      keysByVersion: new Map([[1, keyV1]]),
    });
    const vault = new EnvelopeVault(kms);
    const ctx = { workspaceId: "ws_123", providerId: "openai" };

    const p1 = await vault.encrypt("sk-live-secret-abcdef1234", ctx);
    const p2 = await vault.encrypt("sk-live-secret-abcdef1234", ctx);

    expect(p1.dekIv).not.toBe(p2.dekIv);
    expect(p1.secretIv).not.toBe(p2.secretIv);
    expect(p1.encryptedSecret).not.toContain("sk-live");
    expect(p1.keyMask).toBe("sk-l...1234");
    expect(p1.keyVersion).toBe(1);

    const decrypted = await vault.decrypt(p1, ctx);
    expect(decrypted).toBe("sk-live-secret-abcdef1234");
  });

  it("rejects decryption under wrong tenant AAD or tampered authTag", async () => {
    const kms = new LocalMasterKeyKmsProvider({
      activeKeyVersion: 1,
      keysByVersion: new Map([[1, keyV1]]),
    });
    const vault = new EnvelopeVault(kms);
    const encrypted = await vault.encrypt("sk-ant-secret-9999", {
      workspaceId: "ws_alpha",
      providerId: "anthropic",
    });

    await expect(
      vault.decrypt(encrypted, { workspaceId: "ws_beta", providerId: "anthropic" }),
    ).rejects.toThrow();

    const tamperedTag = Buffer.from(encrypted.secretAuthTag, "base64");
    tamperedTag[0] = (tamperedTag[0] ?? 0) ^ 0xff;
    await expect(
      vault.decrypt(
        { ...encrypted, secretAuthTag: tamperedTag.toString("base64") },
        { workspaceId: "ws_alpha", providerId: "anthropic" },
      ),
    ).rejects.toThrow();
  });

  it("supports master key versioning and rotation", async () => {
    const kmsV1 = new LocalMasterKeyKmsProvider({
      activeKeyVersion: 1,
      keysByVersion: new Map([[1, keyV1]]),
    });
    const vaultV1 = new EnvelopeVault(kmsV1);
    const ctx = { workspaceId: "ws_1", providerId: "gemini" };
    const oldPayload = await vaultV1.encrypt("AIzaSyTestKey123456", ctx);

    const kmsV2 = new LocalMasterKeyKmsProvider({
      activeKeyVersion: 2,
      keysByVersion: new Map([
        [1, keyV1],
        [2, keyV2],
      ]),
    });
    const vaultV2 = new EnvelopeVault(kmsV2);
    await expect(vaultV2.decrypt(oldPayload, ctx)).resolves.toBe("AIzaSyTestKey123456");

    const newPayload = await vaultV2.encrypt("AIzaSyNewKey987654", ctx);
    expect(newPayload.keyVersion).toBe(2);
    await expect(vaultV2.decrypt(newPayload, ctx)).resolves.toBe("AIzaSyNewKey987654");
  });

  it("validates master key hex and masks short secrets safely", () => {
    expect(() => parseMasterKeyHex("short")).toThrow();
    expect(parseMasterKeyHex("a".repeat(64)).length).toBe(32);
    expect(maskSecret("short")).toBe("****");
    expect(maskSecret("sk-proj-1234567890")).toBe("sk-p...7890");
  });
});
