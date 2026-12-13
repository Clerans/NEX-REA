import type { NextFunction, Request, Response } from "express";
import { normalizeError, type AppLogger } from "@nexvision/observability";

export const createErrorHandler = (logger: AppLogger) =>
  (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    const correlationId = req.correlationId || "unknown";
    const normalized = normalizeError(err, correlationId);

    if (normalized.isInternal) {
      logger.error({ err, correlationId, path: req.originalUrl }, "unhandled_internal_error");
    } else {
      logger.warn(
        {
          correlationId,
          path: req.originalUrl,
          code: normalized.body.error.code,
          statusCode: normalized.statusCode,
        },
        "request_rejected",
      );
    }

    res.status(normalized.statusCode).json(normalized.body);
  };
