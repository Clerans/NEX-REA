import type { UsageResourceType } from "./types.js";

export interface LedgerAggregateBucket {
  readonly resourceType: UsageResourceType;
  readonly eventQuantity: bigint;
  readonly aggregateQuantity: bigint;
}

export interface UsageReconciliationResult {
  readonly matched: boolean;
  readonly eventTotalQuantity: bigint;
  readonly aggregateTotalQuantity: bigint;
  readonly discrepancies: ReadonlyArray<{
    readonly resourceType: UsageResourceType;
    readonly eventQuantity: bigint;
    readonly aggregateQuantity: bigint;
    readonly delta: bigint;
  }>;
}

export const reconcileUsageAggregates = (
  buckets: readonly LedgerAggregateBucket[],
): UsageReconciliationResult => {
  let eventTotalQuantity = 0n;
  let aggregateTotalQuantity = 0n;
  const discrepancies: Array<{
    readonly resourceType: UsageResourceType;
    readonly eventQuantity: bigint;
    readonly aggregateQuantity: bigint;
    readonly delta: bigint;
  }> = [];

  for (const b of buckets) {
    eventTotalQuantity += b.eventQuantity;
    aggregateTotalQuantity += b.aggregateQuantity;
    if (b.eventQuantity !== b.aggregateQuantity) {
      discrepancies.push({
        resourceType: b.resourceType,
        eventQuantity: b.eventQuantity,
        aggregateQuantity: b.aggregateQuantity,
        delta: b.eventQuantity - b.aggregateQuantity,
      });
    }
  }

  return {
    matched: discrepancies.length === 0,
    eventTotalQuantity,
    aggregateTotalQuantity,
    discrepancies,
  };
};
