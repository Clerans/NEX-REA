import { describe, expect, it } from "vitest";
import {
  assembleBoundedProjectContext,
  assertSafeMemoryContent,
  type ProjectMemoryEntry,
} from "./index.js";

describe("@nexvision/memory policy and bounded context assembly", () => {
  it("blocks API keys and secrets from being stored in project memory", () => {
    expect(() =>
      assertSafeMemoryContent("API Key", "Use sk-proj-1234567890abcdef123456 for calls"),
    ).toThrow(/Provider Vault/i);

    expect(() =>
      assertSafeMemoryContent("Valid Fact", "Project targets PostgreSQL 16 with pgvector."),
    ).not.toThrow();
  });

  it("excludes PENDING_APPROVAL, ARCHIVED, and expired memories and respects token budgets", () => {
    const now = new Date("2026-12-13T12:00:00Z");
    const mkMem = (
      id: string,
      status: ProjectMemoryEntry["status"],
      expiresAt: Date | null,
      content = "Fact body",
    ): ProjectMemoryEntry => ({
      id,
      workspaceId: "ws-1",
      projectId: "proj-1",
      memoryType: "USER_FACT",
      status,
      title: `Title ${id}`,
      content,
      sourceRef: `user:${id}`,
      sourceDocumentId: null,
      version: 1,
      expiresAt,
      createdAt: now,
      updatedAt: now,
    });

    const result = assembleBoundedProjectContext({
      projectName: "Alpha",
      instructions: "Always include citations.",
      now,
      maxTokenBudget: 450,
      memories: [
        mkMem("approved-valid", "APPROVED", new Date("2026-12-20T00:00:00Z"), "Use Node.js 22 LTS."),
        mkMem("expired", "APPROVED", new Date("2026-12-10T00:00:00Z"), "Old expired rule."),
        mkMem("pending", "PENDING_APPROVAL", null, "Unapproved note."),
        mkMem("archived", "ARCHIVED", null, "Archived note."),
      ],
      citations: [
        {
          documentId: "doc-1",
          filename: "spec.pdf",
          chunkId: "c-1",
          chunkIndex: 0,
          pageNumber: 3,
          sectionTitle: "Architecture",
          content: "Hybrid search uses RRF ranking.",
          score: 0.032,
        },
      ],
    });

    expect(result.attributedMemories.map((m) => m.id)).toEqual(["approved-valid"]);
    expect(result.contextPromptText).toContain("Use Node.js 22 LTS.");
    expect(result.contextPromptText).not.toContain("Old expired rule.");
    expect(result.contextPromptText).not.toContain("Unapproved note.");
    expect(result.attributedCitations).toHaveLength(1);
    expect(result.attributedCitations[0]?.pageNumber).toBe(3);
  });
});
