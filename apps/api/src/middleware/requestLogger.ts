import type { NextFunction, Request, Response } from "express";
import type { AppLogger } from "@nexvision/observability";

export const requestLoggerMiddleware = (logger: AppLogger) =>
  (req: Request, res: Response, next: NextFunction): void => {
    const start = performance.now();
    res.on("finish", () => {
      const durationMs = Math.round((performance.now() - start) * 100) / 100;
      logger.info(
        {
          correlationId: req.correlationId,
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
