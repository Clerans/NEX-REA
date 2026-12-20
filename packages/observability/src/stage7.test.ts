import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  AlertEngine,
  createLogger,
  ErrorTracker,
  evaluatePlatformSlos,
  formatTraceparent,
  MetricsRegistry,
  parseTraceparent,
  TraceManager,
} from "./index.js";

describe("@nexvision/observability Stage 7", () => {
  it("redacts Stage 5/6 identity secrets (TOTP, recovery codes, reset/challenge tokens) in Pino logs", () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        lines.push(chunk.toString());
        cb();
      },
    });
    const logger = createLogger({ level: "info", stream });
    logger.info(
      {
        totpSecret: "JBSWY3DPEHPK3PXP",
        recoveryCodes: ["AAAA-BBBB-CCCC"],
        challengeToken: "secret-challenge-token",
        password: "StrongPassword!123",
      },
      "auth.test",
    );
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed.totpSecret).toBe("[REDACTED]");
    expect(parsed.recoveryCodes).toBe("[REDACTED]");
    expect(parsed.challengeToken).toBe("[REDACTED]");
    expect(parsed.password).toBe("[REDACTED]");
  });

  it("drops unbounded tenant/user labels and renders Prometheus text", () => {
    const metrics = new MetricsRegistry();
    metrics.incCounter("nexvision_http_requests_total", "HTTP requests", {
      method: "GET",
      status_class: "2xx",
      userId: "should-be-dropped",
      organizationId: "should-be-dropped",
    });
    const prom = metrics.formatPrometheusText();
    expect(prom).toContain('nexvision_http_requests_total{method="GET",status_class="2xx"} 1');
    expect(prom).not.toContain("should-be-dropped");
  });

  it("propagates W3C traceparent spans across async boundaries and survives exporter failures", async () => {
    const tracer = new TraceManager({
      sampleRate: 1,
      exportTimeoutMs: 50,
      exporter: {
        async exportSpans() {
          throw new Error("Exporter offline");
        },
      },
    });

    const parentTp = "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01";
    const parsed = parseTraceparent(parentTp);
    expect(parsed?.traceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");

    const childTraceId = await tracer.runInSpan(
      { name: "http.request", parentTraceparent: parentTp, attributes: { password: "leak" } },
      async (ctx) => {
        expect(formatTraceparent(ctx)).toContain(ctx.traceId);
        return tracer.runInSpan({ name: "db.query" }, async (child) => {
          expect(child.parentSpanId).toBe(ctx.spanId);
          return child.traceId;
        });
      },
    );

    expect(childTraceId).toBe("4bf92f3577b34da6a3ce929d0e0e4736");
    const spans = tracer.getRecentSpans(10);
    expect(spans).toHaveLength(2);
    expect(spans[1]!.attributes.password).toBeUndefined();
    await tracer.shutdown();
  });

  it("fingerprints errors, evaluates SLOs accurately, and deduplicates/recovers alerts", async () => {
    const tracker = new ErrorTracker();
    tracker.capture({
      code: "INTERNAL_ERROR",
      message: "DB connection lost",
      category: "UNEXPECTED_SYSTEM",
      service: "nexvision-api",
    });
    tracker.capture({
      code: "INTERNAL_ERROR",
      message: "DB connection lost",
      category: "UNEXPECTED_SYSTEM",
      service: "nexvision-api",
    });
    expect(tracker.listGroups()).toHaveLength(1);
    expect(tracker.listGroups()[0]!.count).toBe(2);

    const metrics = new MetricsRegistry();
    expect(evaluatePlatformSlos({ metrics, minApiSamples: 5 })[0]!.status).toBe("INSUFFICIENT_DATA");
    for (let i = 0; i < 10; i++) {
      metrics.incCounter("nexvision_http_requests_total", "HTTP", { status_class: "2xx" });
      metrics.observeHistogram("nexvision_http_request_duration_ms", "Dur", 42);
    }
    expect(evaluatePlatformSlos({ metrics, minApiSamples: 5 })[0]!.status).toBe("MEETING");

    let firing = true;
    let notifyCalls = 0;
    const alerts = new AlertEngine(
      [
        {
          id: "high-err",
          name: "High API Errors",
          severity: "CRITICAL",
          service: "nexvision-api",
          threshold: 5,
          cooldownMs: 60_000,
          evaluate: async () => ({ triggered: firing, observedValue: firing ? 10 : 0 }),
        },
      ],
      {
        async notify() {
          notifyCalls += 1;
          throw new Error("Notifier offline");
        },
      },
    );

    const t0 = 1_000_000;
    expect(await alerts.evaluateAll(t0)).toHaveLength(1);
    expect(await alerts.evaluateAll(t0 + 1000)).toHaveLength(1); // deduplicated within cooldown
    expect(notifyCalls).toBe(1);

    firing = false;
    expect(await alerts.evaluateAll(t0 + 2000)).toHaveLength(0);
    expect(alerts.getAlerts().resolvedHistory).toHaveLength(1);
    expect(notifyCalls).toBe(2);
  });
});
