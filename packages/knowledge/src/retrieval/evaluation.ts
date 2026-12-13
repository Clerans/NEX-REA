export interface RetrievalEvalQueryCase {
  readonly queryId: string;
  readonly query: string;
  readonly expectedDocumentIds: readonly string[];
}

export interface RetrievalEvaluationReport {
  readonly k: number;
  readonly queryCount: number;
  readonly recallAtK: number;
  readonly precisionAtK: number;
  readonly meanReciprocalRank: number;
  readonly averageLatencyMs: number;
  readonly p95LatencyMs: number;
}

export async function evaluateRetrievalSuite(params: {
  readonly cases: readonly RetrievalEvalQueryCase[];
  readonly k: number;
  readonly runSearch: (query: string, limit: number) => Promise<readonly { readonly documentId: string }[]>;
}): Promise<RetrievalEvaluationReport> {
  if (params.cases.length === 0) {
    return {
      k: params.k,
      queryCount: 0,
      recallAtK: 0,
      precisionAtK: 0,
      meanReciprocalRank: 0,
      averageLatencyMs: 0,
      p95LatencyMs: 0,
    };
  }

  let sumRecall = 0;
  let sumPrecision = 0;
  let sumRr = 0;
  const latencies: number[] = [];

  for (const tc of params.cases) {
    const start = performance.now();
    const hits = await params.runSearch(tc.query, params.k);
    latencies.push(performance.now() - start);

    const expected = new Set(tc.expectedDocumentIds);
    const uniqueTopDocIds: string[] = [];
    for (const h of hits) {
      if (!uniqueTopDocIds.includes(h.documentId)) {
        uniqueTopDocIds.push(h.documentId);
      }
      if (uniqueTopDocIds.length >= params.k) break;
    }

    let relevantFound = 0;
    let firstRelevantRank = 0;
    uniqueTopDocIds.forEach((docId, idx) => {
      if (expected.has(docId)) {
        relevantFound += 1;
        if (firstRelevantRank === 0) firstRelevantRank = idx + 1;
      }
    });

    sumRecall += expected.size > 0 ? relevantFound / expected.size : 0;
    sumPrecision += params.k > 0 ? relevantFound / params.k : 0;
    sumRr += firstRelevantRank > 0 ? 1 / firstRelevantRank : 0;
  }

  const sortedLat = [...latencies].sort((a, b) => a - b);
  const p95Idx = Math.min(sortedLat.length - 1, Math.floor(sortedLat.length * 0.95));
  const avgLat = latencies.reduce((a, b) => a + b, 0) / latencies.length;

  return {
    k: params.k,
    queryCount: params.cases.length,
    recallAtK: Number((sumRecall / params.cases.length).toFixed(4)),
    precisionAtK: Number((sumPrecision / params.cases.length).toFixed(4)),
    meanReciprocalRank: Number((sumRr / params.cases.length).toFixed(4)),
    averageLatencyMs: Number(avgLat.toFixed(2)),
    p95LatencyMs: Number((sortedLat[p95Idx] ?? 0).toFixed(2)),
  };
}
