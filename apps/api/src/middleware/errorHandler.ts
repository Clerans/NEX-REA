import type { NextFunction, Request, Response } from "express";
import { normalizeError, type AppLogger } from "@nexvision/observability";
import type { PlatformTelemetry } from "../observability/telemetry.js";

export const createErrorHandler = (logger: AppLogger, telemetry?: PlatformTelemetry) =>
  (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    const correlationId = req.correlationId || "unknown";
    const traceId = telemetry?.tracer.getCurrentContext()?.traceId;
    const normalized = normalizeError(err, correlationId);

    telemetry?.errors.capture({
      code: normalized.body.error.code,
      message: normalized.body.error.message,
      category: normalized.isInternal ? "UNEXPECTED_SYSTEM" : "EXPECTED_BUSINESS",
      service: "nexvision-api",
      correlationId,
      ...(traceId ? { traceId } : {}),
    });

    if (normalized.isInternal) {
      logger.error(
        { err, correlationId, ...(traceId ? { traceId } : {}), path: req.originalUrl },
        "unhandled_internal_error",
      );
    } else {
      logger.warn(
        {
          correlationId,
          ...(traceId ? { traceId } : {}),
          path: req.originalUrl,
          code: normalized.body.error.code,
          statusCode: normalized.statusCode,
        },
        "request_rejected",
      );
    }

    res.status(normalized.statusCode).json(normalized.body);
  };
