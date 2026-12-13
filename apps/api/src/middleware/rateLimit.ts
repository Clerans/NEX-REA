import type { NextFunction, Request, Response } from "express";
import type { Redis } from "ioredis";
import { appError } from "@nexvision/shared";

const RATE_LIMIT_LUA = `
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
local ttl = redis.call("PTTL", KEYS[1])
return {current, ttl}
`;

export interface RateLimitOptions {
  readonly bucket: string;
  readonly maxRequests: number;
  readonly windowMs: number;
  readonly keyGenerator?: (req: Request) => string;
}

export const createRateLimiter = (redis: Redis, options: RateLimitOptions) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const subject = options.keyGenerator ? options.keyGenerator(req) : req.ip || "unknown";
    const key = `ratelimit:${options.bucket}:${subject}`;

    const raw = (await redis.eval(RATE_LIMIT_LUA, 1, key, String(options.windowMs))) as [number, number];
    const count = Number(raw[0] ?? 1);
    const pttl = Math.max(1000, Number(raw[1] ?? options.windowMs));
    const remaining = Math.max(0, options.maxRequests - count);

    res.setHeader("X-RateLimit-Limit", String(options.maxRequests));
    res.setHeader("X-RateLimit-Remaining", String(remaining));

    if (count > options.maxRequests) {
      const retryAfterSec = Math.ceil(pttl / 1000);
      res.setHeader("Retry-After", String(retryAfterSec));
      next(
        appError("RATE_LIMITED", "Too many requests. Please slow down.", 429, {
          retryable: true,
          details: { retryAfterSeconds: retryAfterSec },
        }),
      );
      return;
    }

    next();
  };
