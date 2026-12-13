-- Enable pgvector extension for hybrid semantic retrieval
CREATE EXTENSION IF NOT EXISTS vector;

-- AlterTable
ALTER TABLE "project_document_chunks" ADD COLUMN     "tsv" tsvector;

UPDATE "project_document_chunks"
SET "tsv" = to_tsvector('english', "content")
WHERE "tsv" IS NULL;

CREATE INDEX "project_document_chunks_tsv_gin_idx" ON "project_document_chunks" USING GIN ("tsv");

-- CreateTable
CREATE TABLE "document_chunk_embeddings" (
    "id" UUID NOT NULL,
    "chunk_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID,
    "provider_slug" VARCHAR(64) NOT NULL,
    "embedding_model" VARCHAR(160) NOT NULL,
    "dimensions" INTEGER NOT NULL,
    "embedding" vector NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_chunk_embeddings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "document_chunk_embeddings_workspace_id_project_id_embedding_idx" ON "document_chunk_embeddings"("workspace_id", "project_id", "embedding_model", "dimensions");

-- CreateIndex
CREATE INDEX "document_chunk_embeddings_document_id_idx" ON "document_chunk_embeddings"("document_id");

-- CreateIndex
CREATE UNIQUE INDEX "document_chunk_embeddings_chunk_id_embedding_model_key" ON "document_chunk_embeddings"("chunk_id", "embedding_model");

-- AddForeignKey
ALTER TABLE "document_chunk_embeddings" ADD CONSTRAINT "document_chunk_embeddings_chunk_id_fkey" FOREIGN KEY ("chunk_id") REFERENCES "project_document_chunks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_chunk_embeddings" ADD CONSTRAINT "document_chunk_embeddings_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "project_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Partial HNSW indexes per supported dimension class so mixed-dimension models stay isolated cleanly
CREATE INDEX "doc_chunk_emb_hnsw_1536_idx"
  ON "document_chunk_embeddings" USING hnsw ((embedding::vector(1536)) vector_cosine_ops)
  WHERE dimensions = 1536;

CREATE INDEX "doc_chunk_emb_hnsw_768_idx"
  ON "document_chunk_embeddings" USING hnsw ((embedding::vector(768)) vector_cosine_ops)
  WHERE dimensions = 768;

CREATE INDEX "doc_chunk_emb_hnsw_384_idx"
  ON "document_chunk_embeddings" USING hnsw ((embedding::vector(384)) vector_cosine_ops)
  WHERE dimensions = 384;
