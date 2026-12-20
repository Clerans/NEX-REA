import type { CanonicalUsageEventInput } from "./types.js";

/**
 * Aggregates usage for a root execution strictly across billable leaf events (`isBillable !== false`),
 * ensuring parent summary records never double-count child agent token/tool consumption.
 */
export const aggregateRootExecutionUsage = (
  events: ReadonlyArray<
    Pick<
      CanonicalUsageEventInput,
      | "rootExecutionId"
      | "operationId"
      | "idempotencyKey"
      | "isBillable"
      | "inputTokens"
      | "outputTokens"
      | "cachedTokens"
      | "estimatedCostPicoUsd"
      | "quantity"
      | "resourceType"
    >
  >,
  rootExecutionId: string,
): {
  readonly billableEventCount: number;
  readonly totalInputTokens: number;
  readonly totalOutputTokens: number;
  readonly totalCachedTokens: number;
  readonly totalEstimatedCostPicoUsd: bigint;
  readonly toolExecutionCount: number;
} => {
  const seenKeys = new Set<string>();
  let billableEventCount = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCachedTokens = 0;
  let totalEstimatedCostPicoUsd = 0n;
  let toolExecutionCount = 0;

  for (const ev of events) {
    if (ev.rootExecutionId !== rootExecutionId && ev.operationId !== rootExecutionId) continue;
    if (ev.isBillable === false) continue;
    if (seenKeys.has(ev.idempotencyKey)) continue;
    seenKeys.add(ev.idempotencyKey);

    billableEventCount += 1;
    totalInputTokens += ev.inputTokens ?? 0;
    totalOutputTokens += ev.outputTokens ?? 0;
    totalCachedTokens += ev.cachedTokens ?? 0;
    totalEstimatedCostPicoUsd += ev.estimatedCostPicoUsd;
    if (ev.resourceType === "TOOL_EXECUTION") {
      toolExecutionCount += Number(ev.quantity);
    }
  }

  return {
    billableEventCount,
    totalInputTokens,
    totalOutputTokens,
    totalCachedTokens,
    totalEstimatedCostPicoUsd,
    toolExecutionCount,
  };
};
