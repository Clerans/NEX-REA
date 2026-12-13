export interface RetrievalCandidateItem {
  readonly chunkId: string;
  readonly documentId: string;
  readonly filename: string;
  readonly projectId: string | null;
  readonly chunkIndex: number;
  readonly pageNumber: number | null;
  readonly sectionTitle: string | null;
  readonly content: string;
  readonly rawScore: number;
}

export interface HybridRankedCitation {
  readonly chunkId: string;
  readonly documentId: string;
  readonly filename: string;
  readonly projectId: string | null;
  readonly chunkIndex: number;
  readonly pageNumber: number | null;
  readonly sectionTitle: string | null;
  readonly content: string;
  readonly score: number;
  readonly keywordRank: number | null;
  readonly semanticRank: number | null;
  readonly semanticSimilarity: number | null;
}

/**
 * Reciprocal Rank Fusion (RRF) merges keyword (FTS) and semantic (pgvector) rankings
 * without requiring incomparable raw score calibration. Duplicate chunks are merged.
 */
export function computeReciprocalRankFusion(params: {
  readonly keywordResults: readonly RetrievalCandidateItem[];
  readonly semanticResults: readonly RetrievalCandidateItem[];
  readonly limit: number;
  readonly rrfK?: number;
  readonly minScore?: number;
  readonly minSemanticSimilarity?: number;
}): HybridRankedCitation[] {
  const k = params.rrfK ?? 60;
  const minScore = params.minScore ?? 0;
  const minSemanticSimilarity = params.minSemanticSimilarity ?? 0.15;

  const byChunk = new Map<
    string,
    {
      item: RetrievalCandidateItem;
      rrfScore: number;
      keywordRank: number | null;
      semanticRank: number | null;
      semanticSimilarity: number | null;
    }
  >();

  params.keywordResults.forEach((item, idx) => {
    const rank = idx + 1;
    const contrib = 1 / (k + rank);
    const existing = byChunk.get(item.chunkId);
    if (existing) {
      existing.rrfScore += contrib;
      existing.keywordRank = existing.keywordRank ?? rank;
    } else {
      byChunk.set(item.chunkId, {
        item,
        rrfScore: contrib,
        keywordRank: rank,
        semanticRank: null,
        semanticSimilarity: null,
      });
    }
  });

  params.semanticResults.forEach((item, idx) => {
    if (item.rawScore < minSemanticSimilarity) return;
    const rank = idx + 1;
    const contrib = 1 / (k + rank);
    const existing = byChunk.get(item.chunkId);
    if (existing) {
      existing.rrfScore += contrib;
      existing.semanticRank = existing.semanticRank ?? rank;
      existing.semanticSimilarity = item.rawScore;
    } else {
      byChunk.set(item.chunkId, {
        item,
        rrfScore: contrib,
        keywordRank: null,
        semanticRank: rank,
        semanticSimilarity: item.rawScore,
      });
    }
  });

  return Array.from(byChunk.values())
    .filter((entry) => entry.rrfScore >= minScore)
    .sort((a, b) => {
      if (b.rrfScore !== a.rrfScore) return b.rrfScore - a.rrfScore;
      return a.item.chunkIndex - b.item.chunkIndex;
    })
    .slice(0, params.limit)
    .map((entry) => ({
      chunkId: entry.item.chunkId,
      documentId: entry.item.documentId,
      filename: entry.item.filename,
      projectId: entry.item.projectId,
      chunkIndex: entry.item.chunkIndex,
      pageNumber: entry.item.pageNumber,
      sectionTitle: entry.item.sectionTitle,
      content: entry.item.content,
      score: Number(entry.rrfScore.toFixed(6)),
      keywordRank: entry.keywordRank,
      semanticRank: entry.semanticRank,
      semanticSimilarity:
        entry.semanticSimilarity !== null ? Number(entry.semanticSimilarity.toFixed(4)) : null,
    }));
}
