import type { NextFunction, Request, Response } from "express";
import { resolveCorrelationId } from "@nexvision/observability";

export const correlationIdMiddleware = (req: Request, res: Response, next: NextFunction): void => {
  const correlationId = resolveCorrelationId(req.headers["x-correlation-id"] ?? req.headers["x-request-id"]);
  req.correlationId = correlationId;
  res.setHeader("X-Correlation-Id", correlationId);
  next();
};
