import type { NextFunction, Request, Response } from "express";
import type { AppLogger, TraceManager } from "@nexvision/observability";

export const requestLoggerMiddleware = (logger: AppLogger, tracer?: TraceManager) =>
  (req: Request, res: Response, next: NextFunction): void => {
    const start = performance.now();
    res.on("finish", () => {
      const durationMs = Math.round((performance.now() - start) * 100) / 100;
      const traceId = tracer?.getCurrentContext()?.traceId;
      logger.info(
        {
          event: res.statusCode >= 500 ? "api.request.failed" : "api.request.completed",
          correlationId: req.correlationId,
          ...(traceId ? { traceId } : {}),
          method: req.method,
          path: req.originalUrl,
          statusCode: res.statusCode,
          durationMs,
          userId: req.principal?.userId,
        },
        "http_request",
      );
    });
    next();
  };
