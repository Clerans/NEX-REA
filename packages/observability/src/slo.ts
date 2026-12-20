import type { MetricsRegistry } from "./metrics.js";

export interface SloReportItem {
  readonly name: string;
  readonly sli: string;
  readonly target: number;
  readonly current: number | null;
  readonly unit: "ratio" | "ms";
  readonly windowComplete: boolean;
  readonly sampleCount: number;
  readonly minSamplesRequired: number;
  readonly errorBudgetRemainingRatio: number | null;
  readonly status: "MEETING" | "BREACHING" | "INSUFFICIENT_DATA";
}

export const evaluatePlatformSlos = (params: {
  readonly metrics: MetricsRegistry;
  readonly minApiSamples?: number;
}): readonly SloReportItem[] => {
  const minSamples = params.minApiSamples ?? 20;
  const totalRequests = params.metrics.getCounterTotal("nexvision_http_requests_total");
  const serverErrors = params.metrics.getCounterTotal(
    "nexvision_http_requests_total",
    (l) => l.status_class === "5xx",
  );
  const p95Latency = params.metrics.getHistogramPercentileMs("nexvision_http_request_duration_ms", 95);

  const availTarget = 0.995;
  const availCurrent = totalRequests > 0 ? (totalRequests - serverErrors) / totalRequests : null;
  const availComplete = totalRequests >= minSamples;

  const latTargetMs = 1500;
  const latComplete = totalRequests >= minSamples && p95Latency !== null;

  return [
    {
      name: "API Availability (non-5xx)",
      sli: "non_5xx_requests / total_requests",
      target: availTarget,
      current: availCurrent !== null ? Number(availCurrent.toFixed(4)) : null,
      unit: "ratio",
      windowComplete: availComplete,
      sampleCount: totalRequests,
      minSamplesRequired: minSamples,
      errorBudgetRemainingRatio:
        availCurrent !== null
          ? Number(Math.max(0, 1 - (1 - availCurrent) / (1 - availTarget)).toFixed(4))
          : null,
      status: !availComplete
        ? "INSUFFICIENT_DATA"
        : availCurrent! >= availTarget
          ? "MEETING"
          : "BREACHING",
    },
    {
      name: "API Latency P95",
      sli: "http_request_duration_ms_p95",
      target: latTargetMs,
      current: p95Latency,
      unit: "ms",
      windowComplete: latComplete,
      sampleCount: totalRequests,
      minSamplesRequired: minSamples,
      errorBudgetRemainingRatio: null,
      status: !latComplete
        ? "INSUFFICIENT_DATA"
        : p95Latency! <= latTargetMs
          ? "MEETING"
          : "BREACHING",
    },
  ];
};
