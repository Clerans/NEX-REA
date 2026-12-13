-- CreateEnum
CREATE TYPE "MemoryType" AS ENUM ('PROJECT_INSTRUCTION', 'USER_FACT', 'DOCUMENT_KNOWLEDGE', 'CONVERSATION_SUMMARY', 'PROJECT_PREFERENCE');

-- CreateEnum
CREATE TYPE "MemoryStatus" AS ENUM ('PENDING_APPROVAL', 'APPROVED', 'ARCHIVED');

-- DropIndex
DROP INDEX "project_document_chunks_tsv_gin_idx";

-- CreateTable
CREATE TABLE "project_memories" (
    "id" UUID NOT NULL,
    "workspace_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "memory_type" "MemoryType" NOT NULL,
    "status" "MemoryStatus" NOT NULL DEFAULT 'APPROVED',
    "title" VARCHAR(180) NOT NULL,
    "content" TEXT NOT NULL,
    "source_ref" VARCHAR(240),
    "source_document_id" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "project_memories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "project_memory_history" (
    "id" UUID NOT NULL,
    "memory_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "previous_content" TEXT,
    "new_content" TEXT NOT NULL,
    "changed_by_id" UUID NOT NULL,
    "change_reason" VARCHAR(240),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "project_memory_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "project_memories_project_id_status_updated_at_idx" ON "project_memories"("project_id", "status", "updated_at");

-- CreateIndex
CREATE INDEX "project_memories_workspace_id_project_id_memory_type_idx" ON "project_memories"("workspace_id", "project_id", "memory_type");

-- CreateIndex
CREATE INDEX "project_memories_source_document_id_idx" ON "project_memories"("source_document_id");

-- CreateIndex
CREATE INDEX "project_memory_history_memory_id_version_idx" ON "project_memory_history"("memory_id", "version");

-- CreateIndex
CREATE UNIQUE INDEX "project_memory_history_memory_id_version_key" ON "project_memory_history"("memory_id", "version");

-- AddForeignKey
ALTER TABLE "project_memories" ADD CONSTRAINT "project_memories_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "project_memory_history" ADD CONSTRAINT "project_memory_history_memory_id_fkey" FOREIGN KEY ("memory_id") REFERENCES "project_memories"("id") ON DELETE CASCADE ON UPDATE CASCADE;
