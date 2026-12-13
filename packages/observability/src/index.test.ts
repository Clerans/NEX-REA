import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { appError } from "@nexvision/shared";
import { createLogger, normalizeError, resolveCorrelationId, runHealthChecks } from "./index.js";

describe("observability package", () => {
  it("redacts sensitive fields from structured logs", () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _enc, cb) {
        lines.push(chunk.toString("utf8"));
        cb();
      },
    });
    const logger = createLogger({ stream });
    logger.info(
      {
        apiKey: "sk-secret-123456",
        password: "my-password",
        nested: { refreshToken: "rt-xyz", encryptedSecret: "cipher" },
        safeField: "visible",
      },
      "audit test",
    );

    expect(lines.length).toBe(1);
    const parsed = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(parsed.apiKey).toBe("[REDACTED]");
    expect(parsed.password).toBe("[REDACTED]");
    expect((parsed.nested as Record<string, unknown>).refreshToken).toBe("[REDACTED]");
    expect((parsed.nested as Record<string, unknown>).encryptedSecret).toBe("[REDACTED]");
    expect(parsed.safeField).toBe("visible");
  });

  it("sanitizes correlation IDs and generates UUIDs for invalid headers", () => {
    expect(resolveCorrelationId("req-abc_123.xyz")).toBe("req-abc_123.xyz");
    const generated = resolveCorrelationId("bad\nheader\r\n");
    expect(generated).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("normalizes AppError, Prisma, and unknown errors safely", () => {
    const known = normalizeError(appError("FORBIDDEN", "Access denied", 403), "corr-1");
    expect(known.statusCode).toBe(403);
    expect(known.body.error.code).toBe("FORBIDDEN");

    const prismaDup = normalizeError({ code: "P2002" }, "corr-2");
    expect(prismaDup.statusCode).toBe(409);

    const internal = normalizeError(new Error("db connection string leaked"), "corr-3");
    expect(internal.statusCode).toBe(500);
    expect(internal.body.error.message).not.toContain("leaked");
  });

  it("computes health status and probe timings", async () => {
    const report = await runHealthChecks(
      [
        { name: "postgres", critical: true, check: async () => undefined },
        {
          name: "redis",
          critical: true,
          check: async () => {
            throw new Error("redis down");
          },
        },
      ],
      200,
    );

    expect(report.status).toBe("down");
    expect(report.checks.postgres?.status).toBe("up");
    expect(report.checks.redis?.status).toBe("down");
  });
});
