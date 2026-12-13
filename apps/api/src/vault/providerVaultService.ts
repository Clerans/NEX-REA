import { appError, EnvelopeVault, validateExternalUrl, type DnsResolver } from "@nexvision/shared";
import type { PrismaClient } from "../generated/prisma/client.js";

export interface PublicProviderCredentialDto {
  readonly id: string;
  readonly workspaceId: string;
  readonly providerSlug: string;
  readonly providerDisplayName: string;
  readonly label: string;
  readonly baseUrl: string | null;
  readonly keyMask: string;
  readonly kmsProvider: string;
  readonly kmsKeyId: string;
  readonly keyVersion: number;
  readonly isEnabled: boolean;
  readonly lastVerifiedAt: Date | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface CreateCredentialInput {
  readonly workspaceId: string;
  readonly organizationId: string | null;
  readonly actorUserId: string;
  readonly providerSlug: string;
  readonly label: string;
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly correlationId: string;
  readonly ipAddress: string;
}

const toPublicDto = (row: {
  id: string;
  workspaceId: string;
  label: string;
  baseUrl: string | null;
  keyMask: string;
  kmsProvider: string;
  kmsKeyId: string;
  keyVersion: number;
  isEnabled: boolean;
  lastVerifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  provider: { slug: string; displayName: string };
}): PublicProviderCredentialDto => ({
  id: row.id,
  workspaceId: row.workspaceId,
  providerSlug: row.provider.slug,
  providerDisplayName: row.provider.displayName,
  label: row.label,
  baseUrl: row.baseUrl,
  keyMask: row.keyMask,
  kmsProvider: row.kmsProvider,
  kmsKeyId: row.kmsKeyId,
  keyVersion: row.keyVersion,
  isEnabled: row.isEnabled,
  lastVerifiedAt: row.lastVerifiedAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
});

export class ProviderVaultService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly vault: EnvelopeVault,
    private readonly options: {
      readonly allowLocalProviderUrls: boolean;
      readonly dnsResolver?: DnsResolver;
      readonly testAllowHttpLocalhost?: boolean;
    },
  ) {}

  public async listRegistry() {
    return this.prisma.providerRegistry.findMany({
      where: { isActive: true },
      orderBy: { slug: "asc" },
      select: {
        id: true,
        slug: true,
        displayName: true,
        defaultBaseUrl: true,
        requiresApiKey: true,
        supportsCustomBaseUrl: true,
      },
    });
  }

  public async listWorkspaceCredentials(workspaceId: string): Promise<readonly PublicProviderCredentialDto[]> {
    const rows = await this.prisma.providerCredential.findMany({
      where: { workspaceId },
      include: { provider: { select: { slug: true, displayName: true } } },
      orderBy: { createdAt: "desc" },
    });
    return rows.map(toPublicDto);
  }

  public async createCredential(input: CreateCredentialInput): Promise<PublicProviderCredentialDto> {
    const provider = await this.prisma.providerRegistry.findUnique({
      where: { slug: input.providerSlug.trim().toLowerCase() },
    });
    if (!provider || !provider.isActive) {
      throw appError("NOT_FOUND", `Provider '${input.providerSlug}' is not registered or active.`, 404);
    }

    if (provider.requiresApiKey && (!input.apiKey || !input.apiKey.trim())) {
      throw appError("VALIDATION_ERROR", `Provider '${provider.slug}' requires an API key.`, 400);
    }

    let validatedBaseUrl: string | null = null;
    if (input.baseUrl !== undefined && input.baseUrl.trim() !== "") {
      const isTestLoopback =
        this.options.testAllowHttpLocalhost === true && input.baseUrl.trim().startsWith("http://127.0.0.1");
      if (!provider.supportsCustomBaseUrl && !isTestLoopback) {
        throw appError(
          "VALIDATION_ERROR",
          `Provider '${provider.slug}' does not permit custom base URLs.`,
          400,
        );
      }

      const allowLocal = isTestLoopback || (this.options.allowLocalProviderUrls && provider.slug === "ollama");
      const ssrfResult = await validateExternalUrl(input.baseUrl, {
        allowHttp: allowLocal,
        allowLocalhost: allowLocal,
        ...(this.options.dnsResolver ? { dnsResolver: this.options.dnsResolver } : {}),
      });
      if (!ssrfResult.ok) {
        throw ssrfResult.error;
      }
      validatedBaseUrl = ssrfResult.value.url.toString().replace(/\/+$/, "");
    }

    const secretToEncrypt = input.apiKey?.trim() || "local-no-key";
    const encrypted = await this.vault.encrypt(secretToEncrypt, {
      workspaceId: input.workspaceId,
      providerId: provider.id,
    });

    const created = await this.prisma.$transaction(async (tx) => {
      const cred = await tx.providerCredential.create({
        data: {
          workspaceId: input.workspaceId,
          providerId: provider.id,
          label: input.label.trim(),
          baseUrl: validatedBaseUrl,
          kmsProvider: encrypted.kmsProvider,
          kmsKeyId: encrypted.kmsKeyId,
          keyVersion: encrypted.keyVersion,
          encryptedDek: encrypted.encryptedDek,
          dekIv: encrypted.dekIv,
          dekAuthTag: encrypted.dekAuthTag,
          encryptedSecret: encrypted.encryptedSecret,
          secretIv: encrypted.secretIv,
          secretAuthTag: encrypted.secretAuthTag,
          keyMask: provider.requiresApiKey ? encrypted.keyMask : "none",
          isEnabled: true,
          createdById: input.actorUserId,
        },
        include: { provider: { select: { slug: true, displayName: true } } },
      });

      await tx.auditLog.create({
        data: {
          workspaceId: input.workspaceId,
          organizationId: input.organizationId,
          actorUserId: input.actorUserId,
          action: "provider_credential.created",
          resourceType: "provider_credential",
          resourceId: cred.id,
          correlationId: input.correlationId,
          ipAddress: input.ipAddress,
          metadataJson: {
            providerSlug: provider.slug,
            label: cred.label,
            keyVersion: cred.keyVersion,
            hasCustomBaseUrl: validatedBaseUrl !== null,
          },
        },
      });

      return cred;
    });

    return toPublicDto(created);
  }

  public async deleteCredential(params: {
    readonly workspaceId: string;
    readonly organizationId: string | null;
    readonly credentialId: string;
    readonly actorUserId: string;
    readonly correlationId: string;
    readonly ipAddress: string;
  }): Promise<void> {
    const existing = await this.prisma.providerCredential.findFirst({
      where: { id: params.credentialId, workspaceId: params.workspaceId },
    });
    if (!existing) {
      throw appError("NOT_FOUND", "Provider credential not found in this workspace.", 404);
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.providerCredential.delete({
        where: { id: existing.id },
      });

      await tx.auditLog.create({
        data: {
          workspaceId: params.workspaceId,
          organizationId: params.organizationId,
          actorUserId: params.actorUserId,
          action: "provider_credential.deleted",
          resourceType: "provider_credential",
          resourceId: existing.id,
          correlationId: params.correlationId,
          ipAddress: params.ipAddress,
          metadataJson: { label: existing.label },
        },
      });
    });
  }

  /**
   * Internal server-only decryption method for downstream Phase 2 provider dispatch.
   * Never exposed over any HTTP route.
   */
  public async decryptCredentialForDispatch(workspaceId: string, credentialId: string): Promise<{
    readonly providerSlug: string;
    readonly baseUrl: string | null;
    readonly apiKey: string | null;
  }> {
    const row = await this.prisma.providerCredential.findFirst({
      where: { id: credentialId, workspaceId, isEnabled: true },
      include: { provider: true },
    });
    if (!row) {
      throw appError("NOT_FOUND", "Active provider credential not found in workspace.", 404);
    }

    const plaintext = await this.vault.decrypt(
      {
        kmsProvider: row.kmsProvider,
        kmsKeyId: row.kmsKeyId,
        keyVersion: row.keyVersion,
        encryptedDek: row.encryptedDek,
        dekIv: row.dekIv,
        dekAuthTag: row.dekAuthTag,
        encryptedSecret: row.encryptedSecret,
        secretIv: row.secretIv,
        secretAuthTag: row.secretAuthTag,
        keyMask: row.keyMask,
      },
      { workspaceId: row.workspaceId, providerId: row.providerId },
    );

    return {
      providerSlug: row.provider.slug,
      baseUrl: row.baseUrl ?? row.provider.defaultBaseUrl,
      apiKey: row.provider.requiresApiKey ? plaintext : null,
    };
  }
}
