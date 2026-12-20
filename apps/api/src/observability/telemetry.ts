import type { NextFunction, Request, Response } from "express";
import type { Queue } from "bullmq";
import type { Redis } from "ioredis";
import {
  AlertEngine,
  ErrorTracker,
  MetricsRegistry,
  TraceManager,
} from "@nexvision/observability";
import type { PrismaClient } from "../generated/prisma/client.js";
import { WORKER_HEARTBEAT_KEY, type DocumentJobPayload } from "../documents/documentQueue.js";

export interface PlatformTelemetry {
  readonly metrics: MetricsRegistry;
  readonly tracer: TraceManager;
  readonly errors: ErrorTracker;
  readonly alerts: AlertEngine;
}

export const createPlatformTelemetry = (params: {
  readonly prisma: PrismaClient;
  readonly redis: Redis;
  readonly documentQueue: Queue<DocumentJobPayload>;
  readonly sampleRate?: number;
}): PlatformTelemetry => {
  const metrics = new MetricsRegistry();
  const tracer = new TraceManager({
    sampleRate: params.sampleRate ?? 1.0,
    maxSpans: 500,
  });
  const errors = new ErrorTracker();

  const alerts = new AlertEngine([
    {
      id: "api_5xx_spike",
      name: "API 5xx Error Threshold Exceeded",
      severity: "CRITICAL",
      service: "nexvision-api",
      threshold: 10,
      cooldownMs: 300_000,
      evaluate: async () => {
        const count = metrics.getCounterTotal(
          "nexvision_http_requests_total",
          (l) => l.status_class === "5xx",
        );
        return { triggered: count >= 10, observedValue: count };
      },
    },
    {
      id: "worker_heartbeat_missing",
      name: "Document Worker Heartbeat Missing or Stale",
      severity: "WARNING",
      service: "nexvision-worker",
      threshold: 45_000,
      cooldownMs: 300_000,
      evaluate: async () => {
        const hb = await params.redis.get(WORKER_HEARTBEAT_KEY).catch(() => null);
        if (!hb) return { triggered: true, observedValue: 999_999 };
        const ageMs = Math.max(0, Date.now() - Date.parse(hb));
        return { triggered: !Number.isFinite(ageMs) || ageMs > 45_000, observedValue: ageMs };
      },
    },
    {
      id: "queue_failed_backlog",
      name: "BullMQ Failed Job Count High",
      severity: "WARNING",
      service: "nexvision-worker",
      threshold: 10,
      cooldownMs: 300_000,
      evaluate: async () => {
        const counts = await params.documentQueue.getJobCounts("failed").catch(() => ({ failed: 0 }));
        const failed = counts.failed ?? 0;
        return { triggered: failed >= 10, observedValue: failed };
      },
    },
    {
      id: "provider_unavailable",
      name: "AI Provider Circuit Unavailable",
      severity: "WARNING",
      service: "nexvision-routing",
      threshold: 1,
      cooldownMs: 300_000,
      evaluate: async () => {
        const downCount = await params.prisma.providerHealthSnapshot
          .count({ where: { healthState: "UNAVAILABLE" } })
          .catch(() => 0);
        return { triggered: downCount >= 1, observedValue: downCount };
      },
    },
  ]);

  return { metrics, tracer, errors, alerts };
};

export const createHttpTelemetryMiddleware = (telemetry: PlatformTelemetry) =>
  (req: Request, res: Response, next: NextFunction): void => {
    const start = performance.now();
    const parentTraceparent =
      typeof req.headers.traceparent === "string" ? req.headers.traceparent : undefined;

    void telemetry.tracer.runInSpan(
      {
        name: `HTTP ${req.method}`,
        kind: "SERVER",
        ...(parentTraceparent ? { parentTraceparent } : {}),
        attributes: {
          "http.method": req.method,
          "correlation.id": req.correlationId ?? "unknown",
        },
      },
      async (ctx) => {
        res.setHeader("x-trace-id", ctx.traceId);
        telemetry.metrics.incCounter("nexvision_http_requests_in_flight", "In-flight HTTP requests", {}, 1);

        await new Promise<void>((resolve) => {
          res.on("finish", () => {
            const durationMs = Math.round((performance.now() - start) * 100) / 100;
            const statusClass = `${Math.floor(res.statusCode / 100)}xx`;
            telemetry.metrics.incCounter("nexvision_http_requests_in_flight", "In-flight HTTP requests", {}, -1);
            telemetry.metrics.incCounter("nexvision_http_requests_total", "Total HTTP requests", {
              method: req.method,
              status_class: statusClass,
            });
            telemetry.metrics.observeHistogram(
              "nexvision_http_request_duration_ms",
              "HTTP request duration in ms",
              durationMs,
              { method: req.method, status_class: statusClass },
            );
            resolve();
          });
          next();
        });
      },
    );
  };
