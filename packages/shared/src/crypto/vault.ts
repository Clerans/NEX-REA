import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const AES_ALGORITHM = "aes-256-gcm";
const NONCE_BYTES = 12;
const KEY_BYTES = 32;
const TAG_BYTES = 16;

export interface EnvelopeContext {
  readonly workspaceId: string;
  readonly providerId: string;
}

export interface WrappedDek {
  readonly kmsProvider: string;
  readonly kmsKeyId: string;
  readonly keyVersion: number;
  readonly encryptedDek: string;
  readonly dekIv: string;
  readonly dekAuthTag: string;
}

export interface EncryptedVaultPayload {
  readonly kmsProvider: string;
  readonly kmsKeyId: string;
  readonly keyVersion: number;
  readonly encryptedDek: string;
  readonly dekIv: string;
  readonly dekAuthTag: string;
  readonly encryptedSecret: string;
  readonly secretIv: string;
  readonly secretAuthTag: string;
  readonly keyMask: string;
}

export interface KmsProvider {
  readonly providerName: string;
  readonly activeKeyVersion: number;
  readonly activeKeyId: string;
  wrapDek(dek: Buffer, context: EnvelopeContext): Promise<WrappedDek>;
  unwrapDek(wrapped: WrappedDek, context: EnvelopeContext): Promise<Buffer>;
}

const buildDekAad = (keyVersion: number, ctx: EnvelopeContext): Buffer =>
  Buffer.from(`nexvision:dek:v${keyVersion}:${ctx.workspaceId}:${ctx.providerId}`, "utf8");

const buildSecretAad = (ctx: EnvelopeContext): Buffer =>
  Buffer.from(`nexvision:secret:v1:${ctx.workspaceId}:${ctx.providerId}`, "utf8");

export const maskSecret = (plaintext: string): string => {
  const trimmed = plaintext.trim();
  if (trimmed.length <= 8) {
    return "****";
  }
  const prefix = trimmed.slice(0, 4);
  const suffix = trimmed.slice(-4);
  return `${prefix}...${suffix}`;
};

export const parseMasterKeyHex = (hex: string): Buffer => {
  const normalized = hex.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(normalized)) {
    throw new Error("Master encryption key must be a 64-character hex string (256 bits).");
  }
  return Buffer.from(normalized, "hex");
};

/**
 * Local envelope KEK provider keeping master keys outside PostgreSQL.
 * Supports versioned keyrings for zero-downtime key rotation and mirrors
 * the exact async wrap/unwrap boundary of cloud KMS providers (AWS/GCP/Azure).
 */
export class LocalMasterKeyKmsProvider implements KmsProvider {
  public readonly providerName = "local-master-key";
  public readonly activeKeyVersion: number;
  public readonly activeKeyId: string;
  private readonly keyring: ReadonlyMap<number, Buffer>;

  constructor(options: {
    readonly activeKeyVersion: number;
    readonly keysByVersion: ReadonlyMap<number, Buffer>;
    readonly keyIdPrefix?: string;
  }) {
    if (!options.keysByVersion.has(options.activeKeyVersion)) {
      throw new Error(`Active key version ${options.activeKeyVersion} is missing from keyring.`);
    }
    for (const [version, key] of options.keysByVersion.entries()) {
      if (key.length !== KEY_BYTES) {
        throw new Error(`Master key version ${version} must be ${KEY_BYTES} bytes.`);
      }
    }
    this.activeKeyVersion = options.activeKeyVersion;
    this.activeKeyId = `${options.keyIdPrefix ?? "local-kek"}-v${options.activeKeyVersion}`;
    this.keyring = options.keysByVersion;
  }

  public async wrapDek(dek: Buffer, context: EnvelopeContext): Promise<WrappedDek> {
    if (dek.length !== KEY_BYTES) {
      throw new Error(`DEK must be ${KEY_BYTES} bytes.`);
    }
    const kek = this.keyring.get(this.activeKeyVersion);
    if (!kek) {
      throw new Error(`Active KEK v${this.activeKeyVersion} unavailable.`);
    }
    const iv = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv(AES_ALGORITHM, kek, iv);
    cipher.setAAD(buildDekAad(this.activeKeyVersion, context));
    const ciphertext = Buffer.concat([cipher.update(dek), cipher.final()]);
    const authTag = cipher.getAuthTag();

    return {
      kmsProvider: this.providerName,
      kmsKeyId: this.activeKeyId,
      keyVersion: this.activeKeyVersion,
      encryptedDek: ciphertext.toString("base64"),
      dekIv: iv.toString("base64"),
      dekAuthTag: authTag.toString("base64"),
    };
  }

  public async unwrapDek(wrapped: WrappedDek, context: EnvelopeContext): Promise<Buffer> {
    const kek = this.keyring.get(wrapped.keyVersion);
    if (!kek) {
      throw new Error(`KEK version ${wrapped.keyVersion} is not loaded in keyring.`);
    }
    const iv = Buffer.from(wrapped.dekIv, "base64");
    const tag = Buffer.from(wrapped.dekAuthTag, "base64");
    const ciphertext = Buffer.from(wrapped.encryptedDek, "base64");
    if (iv.length !== NONCE_BYTES || tag.length !== TAG_BYTES) {
      throw new Error("Invalid DEK envelope metadata.");
    }

    const decipher = createDecipheriv(AES_ALGORITHM, kek, iv);
    decipher.setAAD(buildDekAad(wrapped.keyVersion, context));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }
}

export class EnvelopeVault {
  constructor(private readonly kms: KmsProvider) {}

  public async encrypt(plaintext: string, context: EnvelopeContext): Promise<EncryptedVaultPayload> {
    if (!plaintext) {
      throw new Error("Secret value cannot be empty.");
    }
    const dek = randomBytes(KEY_BYTES);
    try {
      const wrapped = await this.kms.wrapDek(dek, context);
      const secretIv = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv(AES_ALGORITHM, dek, secretIv);
      cipher.setAAD(buildSecretAad(context));
      const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
      const secretAuthTag = cipher.getAuthTag();

      return {
        kmsProvider: wrapped.kmsProvider,
        kmsKeyId: wrapped.kmsKeyId,
        keyVersion: wrapped.keyVersion,
        encryptedDek: wrapped.encryptedDek,
        dekIv: wrapped.dekIv,
        dekAuthTag: wrapped.dekAuthTag,
        encryptedSecret: ciphertext.toString("base64"),
        secretIv: secretIv.toString("base64"),
        secretAuthTag: secretAuthTag.toString("base64"),
        keyMask: maskSecret(plaintext),
      };
    } finally {
      dek.fill(0);
    }
  }

  public async decrypt(payload: EncryptedVaultPayload, context: EnvelopeContext): Promise<string> {
    const dek = await this.kms.unwrapDek(
      {
        kmsProvider: payload.kmsProvider,
        kmsKeyId: payload.kmsKeyId,
        keyVersion: payload.keyVersion,
        encryptedDek: payload.encryptedDek,
        dekIv: payload.dekIv,
        dekAuthTag: payload.dekAuthTag,
      },
      context,
    );

    try {
      const iv = Buffer.from(payload.secretIv, "base64");
      const tag = Buffer.from(payload.secretAuthTag, "base64");
      const ciphertext = Buffer.from(payload.encryptedSecret, "base64");
      if (iv.length !== NONCE_BYTES || tag.length !== TAG_BYTES) {
        throw new Error("Invalid secret ciphertext metadata.");
      }

      const decipher = createDecipheriv(AES_ALGORITHM, dek, iv);
      decipher.setAAD(buildSecretAad(context));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    } finally {
      dek.fill(0);
    }
  }
}
