import { isMemoryActive } from "./policy.js";
import type { ProjectMemoryEntry, RetrievedCitationInput } from "./types.js";

export interface ContextAssemblyResult {
  readonly contextPromptText: string | null;
  readonly attributedMemories: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly memoryType: string;
    readonly sourceRef: string | null;
  }>;
  readonly attributedCitations: ReadonlyArray<{
    readonly documentId: string;
    readonly chunkId: string;
    readonly filename: string;
    readonly pageNumber: number | null;
    readonly sectionTitle: string | null;
  }>;
  readonly estimatedTokens: number;
}

const estimateTokens = (text: string): number => Math.max(1, Math.ceil(text.length / 4));

const PRIORITY_BY_TYPE: Record<string, number> = {
  PROJECT_INSTRUCTION: 1,
  PROJECT_PREFERENCE: 2,
  USER_FACT: 3,
  DOCUMENT_KNOWLEDGE: 4,
  CONVERSATION_SUMMARY: 5,
};

export function assembleBoundedProjectContext(params: {
  readonly projectName: string;
  readonly instructions?: string | null;
  readonly memories: readonly ProjectMemoryEntry[];
  readonly citations: readonly RetrievedCitationInput[];
  readonly maxTokenBudget?: number;
  readonly now?: Date;
}): ContextAssemblyResult {
  const budget = Math.max(400, params.maxTokenBudget ?? 2800);
  const now = params.now ?? new Date();
  let usedTokens = 0;
  const sections: string[] = [];

  if (params.instructions?.trim()) {
    const inst = params.instructions.trim().slice(0, 3200);
    usedTokens += estimateTokens(inst);
    sections.push(`[Project Instructions — ${params.projectName}]\n${inst}`);
  }

  // Filter strictly to APPROVED and unexpired memories, ordered by category priority then recency
  const activeMemories = params.memories
    .filter((m) => isMemoryActive(m, now))
    .sort((a, b) => {
      const pa = PRIORITY_BY_TYPE[a.memoryType] ?? 99;
      const pb = PRIORITY_BY_TYPE[b.memoryType] ?? 99;
      if (pa !== pb) return pa - pb;
      return b.updatedAt.getTime() - a.updatedAt.getTime();
    });

  const memoryBudget = Math.floor(budget * 0.45);
  let memoryTokens = 0;
  const attributedMemories: Array<{
    id: string;
    title: string;
    memoryType: string;
    sourceRef: string | null;
  }> = [];
  const memoryLines: string[] = [];

  for (const m of activeMemories) {
    const line = `- [${m.memoryType}] ${m.title}: ${m.content}${m.sourceRef ? ` (source: ${m.sourceRef})` : ""}`;
    const tok = estimateTokens(line);
    if (memoryTokens + tok > memoryBudget || usedTokens + tok > budget) {
      break;
    }
    memoryTokens += tok;
    usedTokens += tok;
    memoryLines.push(line);
    attributedMemories.push({
      id: m.id,
      title: m.title,
      memoryType: m.memoryType,
      sourceRef: m.sourceRef,
    });
  }

  if (memoryLines.length > 0) {
    sections.push(`[Approved Project Knowledge & Memory]\n${memoryLines.join("\n")}`);
  }

  const attributedCitations: Array<{
    documentId: string;
    chunkId: string;
    filename: string;
    pageNumber: number | null;
    sectionTitle: string | null;
  }> = [];
  const citationBlocks: string[] = [];

  for (const c of params.citations) {
    const metaParts = [
      `file="${c.filename}"`,
      `docId="${c.documentId}"`,
      `chunkId="${c.chunkId}"`,
      ...(c.pageNumber ? [`page=${c.pageNumber}`] : []),
      ...(c.sectionTitle ? [`section="${c.sectionTitle}"`] : []),
    ];
    const block = `[Source Citation ${metaParts.join(" ")}]\n${c.content}`;
    const tok = estimateTokens(block);
    if (usedTokens + tok > budget) {
      break;
    }
    usedTokens += tok;
    citationBlocks.push(block);
    attributedCitations.push({
      documentId: c.documentId,
      chunkId: c.chunkId,
      filename: c.filename,
      pageNumber: c.pageNumber,
      sectionTitle: c.sectionTitle,
    });
  }

  if (citationBlocks.length > 0) {
    sections.push(`[Retrieved Document Citations]\n${citationBlocks.join("\n\n")}`);
  }

  return {
    contextPromptText: sections.length > 0 ? sections.join("\n\n---\n\n") : null,
    attributedMemories,
    attributedCitations,
    estimatedTokens: usedTokens,
  };
}
