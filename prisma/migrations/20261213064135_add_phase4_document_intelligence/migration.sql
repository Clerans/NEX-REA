-- CreateEnum
CREATE TYPE "DocumentJobStatus" AS ENUM ('QUEUED', 'ACTIVE', 'COMPLETED', 'FAILED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "DocumentStatus" ADD VALUE 'UPLOADED';
ALTER TYPE "DocumentStatus" ADD VALUE 'QUEUED';
ALTER TYPE "DocumentStatus" ADD VALUE 'INDEXING';
ALTER TYPE "DocumentStatus" ADD VALUE 'COMPLETED';

-- AlterTable
ALTER TABLE "project_document_chunks" ADD COLUMN     "page_number" INTEGER,
ADD COLUMN     "section_title" VARCHAR(240);

-- AlterTable
ALTER TABLE "project_documents" ADD COLUMN     "completed_at" TIMESTAMP(3),
ADD COLUMN     "format" VARCHAR(32) NOT NULL DEFAULT 'TXT',
ADD COLUMN     "is_scanned" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "metadata_json" JSONB,
ADD COLUMN     "page_count" INTEGER,
ADD COLUMN     "processing_attempt" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "queued_at" TIMESTAMP(3),
ADD COLUMN     "started_at" TIMESTAMP(3),
ADD COLUMN     "storage_key" VARCHAR(512);

-- CreateTable
CREATE TABLE "document_jobs" (
    "id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "queue_name" VARCHAR(80) NOT NULL,
    "job_key" VARCHAR(180) NOT NULL,
    "bull_job_id" VARCHAR(120),
    "status" "DocumentJobStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts_made" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "last_error" TEXT,
    "queued_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "document_jobs_job_key_key" ON "document_jobs"("job_key");

-- CreateIndex
CREATE INDEX "document_jobs_document_id_created_at_idx" ON "document_jobs"("document_id", "created_at");

-- CreateIndex
CREATE INDEX "document_jobs_workspace_id_status_idx" ON "document_jobs"("workspace_id", "status");

-- AddForeignKey
ALTER TABLE "document_jobs" ADD CONSTRAINT "document_jobs_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "project_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
