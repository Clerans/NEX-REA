import { randomUUID } from "node:crypto";
import type { AppLogger } from "@nexvision/observability";
import type { ProviderSlug } from "@nexvision/providers";
import {
  computeReciprocalRankFusion,
  formatPgVectorLiteral,
  type EmbeddingCredentials,
  type EmbeddingProvider,
  type HybridRankedCitation,
  type RetrievalCandidateItem,
} from "@nexvision/knowledge";
import { Prisma, type PrismaClient } from "../generated/prisma/client.js";
import { resolveProjectAccess, resolveWorkspaceAccess } from "../rbac/policy.js";
import type { ProviderVaultService } from "../vault/providerVaultService.js";

const EMBEDDING_PROVIDER_ORDER: readonly ProviderSlug[] = ["openai", "gemini", "ollama"];
const EMBEDDING_BATCH_SIZE = 32;

interface SqlSearchRow {
  chunk_id: string;
  document_id: string;
  filename: string;
  project_id: string | null;
  chunk_index: number;
  page_number: number | null;
  section_title: string | null;
  content: string;
  raw_score: number;
}

export interface HybridSearchResponse {
  readonly citations: readonly HybridRankedCitation[];
  readonly retrievalMode: "hybrid" | "fts_only";
  readonly embeddingModel: string | null;
  readonly dimensions: number | null;
  readonly latencyMs: number;
}

export class HybridRetrievalService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly vaultService: ProviderVaultService,
    private readonly embeddingProviders: ReadonlyMap<string, EmbeddingProvider>,
    private readonly logger: AppLogger,
  ) {}

  public async resolveWorkspaceEmbedder(
    workspaceId: string,
    override?: { readonly provider?: ProviderSlug; readonly model?: string },
  ): Promise<{
    readonly provider: EmbeddingProvider;
    readonly model: string;
    readonly credentials: EmbeddingCredentials;
  } | null> {
    const credentials = await this.prisma.providerCredential.findMany({
      where: { workspaceId, isEnabled: true },
      include: { provider: true },
      orderBy: { createdAt: "asc" },
    });

    const preferredOrder = override?.provider
      ? [override.provider, ...EMBEDDING_PROVIDER_ORDER.filter((p) => p !== override.provider)]
      : EMBEDDING_PROVIDER_ORDER;

    for (const slug of preferredOrder) {
      const adapter = this.embeddingProviders.get(slug);
      if (!adapter) continue;
      const row = credentials.find((c) => c.provider.slug === slug);
      if (!row) continue;

      const decrypted = await this.vaultService.decryptCredentialForDispatch(workspaceId, row.id);
      return {
        provider: adapter,
        model: override?.model || adapter.defaultModel,
        credentials: {
          provider: slug,
          apiKey: decrypted.apiKey,
          baseUrl: decrypted.baseUrl ?? "",
        },
      };
    }

    return null;
  }

  public async indexDocumentEmbeddings(params: {
    readonly documentId: string;
    readonly workspaceId: string;
    readonly projectId: string | null;
    readonly chunks: readonly { readonly id: string; readonly content: string }[];
    readonly providerOverride?: ProviderSlug;
    readonly modelOverride?: string;
  }): Promise<{ readonly indexedCount: number; readonly model: string | null; readonly dimensions: number | null }> {
    if (params.chunks.length === 0) {
      return { indexedCount: 0, model: null, dimensions: null };
    }

    const embedder = await this.resolveWorkspaceEmbedder(
      params.workspaceId,
      params.providerOverride || params.modelOverride
        ? {
            ...(params.providerOverride ? { provider: params.providerOverride } : {}),
            ...(params.modelOverride ? { model: params.modelOverride } : {}),
          }
        : undefined,
    );

    if (!embedder) {
      return { indexedCount: 0, model: null, dimensions: null };
    }

    let totalIndexed = 0;
    let detectedDims: number | null = null;

    for (let i = 0; i < params.chunks.length; i += EMBEDDING_BATCH_SIZE) {
      const batch = params.chunks.slice(i, i + EMBEDDING_BATCH_SIZE);
      const res = await embedder.provider.embed({
        texts: batch.map((c) => c.content),
        model: embedder.model,
        credentials: embedder.credentials,
      });

      if (res.vectors.length !== batch.length || res.dimensions <= 0) {
        this.logger.warn(
          { documentId: params.documentId, expected: batch.length, received: res.vectors.length },
          "embedding_batch_mismatch",
        );
        continue;
      }

      if (detectedDims !== null && detectedDims !== res.dimensions) {
        throw new Error(
          `Incompatible embedding dimensions (${res.dimensions} vs ${detectedDims}) for model '${res.model}'.`,
        );
      }
      detectedDims = res.dimensions;

      for (let j = 0; j < batch.length; j++) {
        const chunk = batch[j]!;
        const vec = res.vectors[j]!;
        const vecLiteral = formatPgVectorLiteral(vec);
        const embId = randomUUID();

        await this.prisma.$executeRaw`
          INSERT INTO "document_chunk_embeddings" (
            "id", "chunk_id", "document_id", "workspace_id", "project_id",
            "provider_slug", "embedding_model", "dimensions", "embedding",
            "created_at", "updated_at"
          )
          VALUES (
            ${embId}::uuid,
            ${chunk.id}::uuid,
            ${params.documentId}::uuid,
            ${params.workspaceId}::uuid,
            ${params.projectId}::uuid,
            ${embedder.provider.slug},
            ${res.model},
            ${res.dimensions},
            ${vecLiteral}::vector,
            NOW(),
            NOW()
          )
          ON CONFLICT ("chunk_id", "embedding_model")
          DO UPDATE SET
            "dimensions" = EXCLUDED."dimensions",
            "embedding" = EXCLUDED."embedding",
            "provider_slug" = EXCLUDED."provider_slug",
            "updated_at" = NOW()
        `;
        totalIndexed += 1;
      }
    }

    return {
      indexedCount: totalIndexed,
      model: embedder.model,
      dimensions: detectedDims,
    };
  }

  public async searchWorkspaceKnowledge(params: {
    readonly workspaceId: string;
    readonly userId: string;
    readonly query: string;
    readonly projectId?: string;
    readonly documentIds?: readonly string[];
    readonly limit?: number;
    readonly minScore?: number;
    readonly embeddingOverride?: { readonly provider?: ProviderSlug; readonly model?: string };
  }): Promise<HybridSearchResponse> {
    const startMs = performance.now();
    const limit = Math.max(1, Math.min(20, params.limit ?? 6));

    // 1. Strict Workspace & Project RBAC Resolution
    const wsAccess = await resolveWorkspaceAccess(this.prisma, params.userId, params.workspaceId);
    const isWorkspaceAdmin =
      wsAccess.workspaceType === "PERSONAL" ||
      wsAccess.roleKey === "OWNER" ||
      wsAccess.roleKey === "ADMIN";

    let allowedProjectIds: string[] | null = null;
    if (params.projectId) {
      const projAccess = await resolveProjectAccess(this.prisma, params.userId, params.projectId);
      if (projAccess.project.workspaceId !== params.workspaceId) {
        return {
          citations: [],
          retrievalMode: "fts_only",
          embeddingModel: null,
          dimensions: null,
          latencyMs: 0,
        };
      }
      allowedProjectIds = [params.projectId];
    } else if (!isWorkspaceAdmin) {
      const visibleProjects = await this.prisma.project.findMany({
        where: {
          workspaceId: params.workspaceId,
          isArchived: false,
          OR: [
            { createdById: params.userId },
            { members: { none: {} } },
            { members: { some: { userId: params.userId } } },
          ],
        },
        select: { id: true },
      });
      allowedProjectIds = visibleProjects.map((p) => p.id);
    }

    const scopeSql = this.buildScopeFilterSql({
      workspaceId: params.workspaceId,
      ...(params.projectId ? { explicitProjectId: params.projectId } : {}),
      allowedProjectIds,
      ...(params.documentIds ? { documentIds: params.documentIds } : {}),
    });

    // 2. PostgreSQL Full-Text Search (tsvector + plainto_tsquery + ts_rank_cd)
    const ftsRows = await this.prisma.$queryRaw<SqlSearchRow[]>(Prisma.sql`
      SELECT
        c."id"::text AS chunk_id,
        c."document_id"::text AS document_id,
        d."filename" AS filename,
        d."project_id"::text AS project_id,
        c."chunk_index" AS chunk_index,
        c."page_number" AS page_number,
        c."section_title" AS section_title,
        c."content" AS content,
        ts_rank_cd(COALESCE(c."tsv", to_tsvector('english', c."content")), plainto_tsquery('english', ${params.query}))::double precision AS raw_score
      FROM "project_document_chunks" c
      INNER JOIN "project_documents" d ON d."id" = c."document_id"
      WHERE ${scopeSql}
        AND COALESCE(c."tsv", to_tsvector('english', c."content")) @@ plainto_tsquery('english', ${params.query})
      ORDER BY raw_score DESC, c."chunk_index" ASC
      LIMIT ${limit * 4}
    `);

    const keywordResults: RetrievalCandidateItem[] = ftsRows.map((r) => ({
      chunkId: r.chunk_id,
      documentId: r.document_id,
      filename: r.filename,
      projectId: r.project_id,
      chunkIndex: r.chunk_index,
      pageNumber: r.page_number,
      sectionTitle: r.section_title,
      content: r.content,
      rawScore: Number(r.raw_score),
    }));

    // 3. Semantic pgvector Cosine Similarity Search (if workspace has an active embedder + compatible vectors)
    let semanticResults: RetrievalCandidateItem[] = [];
    let usedModel: string | null = null;
    let usedDims: number | null = null;

    const embedder = await this.resolveWorkspaceEmbedder(params.workspaceId, params.embeddingOverride);
    if (embedder) {
      try {
        const queryEmb = await embedder.provider.embed({
          texts: [params.query],
          model: embedder.model,
          credentials: embedder.credentials,
        });
        const vec = queryEmb.vectors[0];
        if (vec && queryEmb.dimensions > 0) {
          usedModel = queryEmb.model;
          usedDims = queryEmb.dimensions;
          const vecLiteral = formatPgVectorLiteral(vec);

          const vecRows = await this.queryVectorMatches({
            scopeSql,
            vecLiteral,
            model: queryEmb.model,
            dimensions: queryEmb.dimensions,
            topK: limit * 4,
          });

          semanticResults = vecRows.map((r) => ({
            chunkId: r.chunk_id,
            documentId: r.document_id,
            filename: r.filename,
            projectId: r.project_id,
            chunkIndex: r.chunk_index,
            pageNumber: r.page_number,
            sectionTitle: r.section_title,
            content: r.content,
            rawScore: Number(r.raw_score),
          }));
        }
      } catch (err) {
        this.logger.warn(
          { workspaceId: params.workspaceId, err: err instanceof Error ? err.message : String(err) },
          "semantic_retrieval_fallback_fts",
        );
      }
    }

    const citations = computeReciprocalRankFusion({
      keywordResults,
      semanticResults,
      limit,
      ...(params.minScore !== undefined ? { minScore: params.minScore } : {}),
    });

    return {
      citations,
      retrievalMode: semanticResults.length > 0 ? "hybrid" : "fts_only",
      embeddingModel: usedModel,
      dimensions: usedDims,
      latencyMs: Number((performance.now() - startMs).toFixed(2)),
    };
  }

  private buildScopeFilterSql(params: {
    readonly workspaceId: string;
    readonly explicitProjectId?: string;
    readonly allowedProjectIds: readonly string[] | null;
    readonly documentIds?: readonly string[];
  }): Prisma.Sql {
    const clauses: Prisma.Sql[] = [
      Prisma.sql`d."workspace_id" = ${params.workspaceId}::uuid`,
      Prisma.sql`d."status" IN ('READY', 'COMPLETED')`,
    ];

    if (params.explicitProjectId) {
      clauses.push(Prisma.sql`d."project_id" = ${params.explicitProjectId}::uuid`);
    } else if (params.allowedProjectIds !== null) {
      if (params.allowedProjectIds.length === 0) {
        clauses.push(Prisma.sql`d."project_id" IS NULL`);
      } else {
        const listSql = Prisma.join(params.allowedProjectIds.map((id) => Prisma.sql`${id}::uuid`));
        clauses.push(Prisma.sql`(d."project_id" IS NULL OR d."project_id" IN (${listSql}))`);
      }
    }

    if (params.documentIds && params.documentIds.length > 0) {
      const docSql = Prisma.join(params.documentIds.map((id) => Prisma.sql`${id}::uuid`));
      clauses.push(Prisma.sql`d."id" IN (${docSql})`);
    }

    return Prisma.join(clauses, " AND ");
  }

  private async queryVectorMatches(params: {
    readonly scopeSql: Prisma.Sql;
    readonly vecLiteral: string;
    readonly model: string;
    readonly dimensions: number;
    readonly topK: number;
  }): Promise<SqlSearchRow[]> {
    // Use HNSW partial-index cast for standard dimension classes (1536, 768, 384)
    if (params.dimensions === 1536) {
      return this.prisma.$queryRaw<SqlSearchRow[]>(Prisma.sql`
        SELECT
          c."id"::text AS chunk_id,
          c."document_id"::text AS document_id,
          d."filename" AS filename,
          d."project_id"::text AS project_id,
          c."chunk_index" AS chunk_index,
          c."page_number" AS page_number,
          c."section_title" AS section_title,
          c."content" AS content,
          (1.0 - ((e."embedding"::vector(1536)) <=> ${params.vecLiteral}::vector(1536)))::double precision AS raw_score
        FROM "document_chunk_embeddings" e
        INNER JOIN "project_document_chunks" c ON c."id" = e."chunk_id"
        INNER JOIN "project_documents" d ON d."id" = e."document_id"
        WHERE ${params.scopeSql}
          AND e."embedding_model" = ${params.model}
          AND e."dimensions" = 1536
        ORDER BY (e."embedding"::vector(1536)) <=> ${params.vecLiteral}::vector(1536) ASC
        LIMIT ${params.topK}
      `);
    }

    if (params.dimensions === 768) {
      return this.prisma.$queryRaw<SqlSearchRow[]>(Prisma.sql`
        SELECT
          c."id"::text AS chunk_id,
          c."document_id"::text AS document_id,
          d."filename" AS filename,
          d."project_id"::text AS project_id,
          c."chunk_index" AS chunk_index,
          c."page_number" AS page_number,
          c."section_title" AS section_title,
          c."content" AS content,
          (1.0 - ((e."embedding"::vector(768)) <=> ${params.vecLiteral}::vector(768)))::double precision AS raw_score
        FROM "document_chunk_embeddings" e
        INNER JOIN "project_document_chunks" c ON c."id" = e."chunk_id"
        INNER JOIN "project_documents" d ON d."id" = e."document_id"
        WHERE ${params.scopeSql}
          AND e."embedding_model" = ${params.model}
          AND e."dimensions" = 768
        ORDER BY (e."embedding"::vector(768)) <=> ${params.vecLiteral}::vector(768) ASC
        LIMIT ${params.topK}
      `);
    }

    if (params.dimensions === 384) {
      return this.prisma.$queryRaw<SqlSearchRow[]>(Prisma.sql`
        SELECT
          c."id"::text AS chunk_id,
          c."document_id"::text AS document_id,
          d."filename" AS filename,
          d."project_id"::text AS project_id,
          c."chunk_index" AS chunk_index,
          c."page_number" AS page_number,
          c."section_title" AS section_title,
          c."content" AS content,
          (1.0 - ((e."embedding"::vector(384)) <=> ${params.vecLiteral}::vector(384)))::double precision AS raw_score
        FROM "document_chunk_embeddings" e
        INNER JOIN "project_document_chunks" c ON c."id" = e."chunk_id"
        INNER JOIN "project_documents" d ON d."id" = e."document_id"
        WHERE ${params.scopeSql}
          AND e."embedding_model" = ${params.model}
          AND e."dimensions" = 384
        ORDER BY (e."embedding"::vector(384)) <=> ${params.vecLiteral}::vector(384) ASC
        LIMIT ${params.topK}
      `);
    }

    return this.prisma.$queryRaw<SqlSearchRow[]>(Prisma.sql`
      SELECT
        c."id"::text AS chunk_id,
        c."document_id"::text AS document_id,
        d."filename" AS filename,
        d."project_id"::text AS project_id,
        c."chunk_index" AS chunk_index,
        c."page_number" AS page_number,
        c."section_title" AS section_title,
        c."content" AS content,
        (1.0 - (e."embedding" <=> ${params.vecLiteral}::vector))::double precision AS raw_score
      FROM "document_chunk_embeddings" e
      INNER JOIN "project_document_chunks" c ON c."id" = e."chunk_id"
      INNER JOIN "project_documents" d ON d."id" = e."document_id"
      WHERE ${params.scopeSql}
        AND e."embedding_model" = ${params.model}
        AND e."dimensions" = ${params.dimensions}
      ORDER BY e."embedding" <=> ${params.vecLiteral}::vector ASC
      LIMIT ${params.topK}
    `);
  }
}
