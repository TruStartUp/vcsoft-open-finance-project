import { createHmac } from "node:crypto";
import type { RequestHandler } from "express";
import type { RateLimitRule } from "../config.js";
import type { Database } from "../db.js";
import { AppError } from "../errors.js";

export interface RateLimiterDeps {
  db: Database;
  keySecret: string;
  now?: () => Date;
}

export class RateLimiter {
  readonly #now: () => Date;

  constructor(private readonly deps: RateLimiterDeps) {
    this.#now = deps.now ?? (() => new Date());
  }

  async hit(name: string, client: string, rule: RateLimitRule): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
    const now = this.#now().getTime();
    const windowMs = rule.windowSeconds * 1000;
    const windowStart = new Date(Math.floor(now / windowMs) * windowMs);
    const expiresAt = new Date(windowStart.getTime() + windowMs);
    const bucket = `${name}:${createHmac("sha256", this.deps.keySecret).update(`rate-limit\n${client}`).digest("base64url")}`;
    const [row] = await this.deps.db.$queryRaw<{ hits: number }[]>`
      INSERT INTO rate_limit_counters (bucket, window_start, hits, expires_at)
      VALUES (${bucket}, ${windowStart}, 1, ${expiresAt})
      ON CONFLICT (bucket, window_start) DO UPDATE SET hits = rate_limit_counters.hits + 1
      RETURNING hits`;
    return { allowed: (row?.hits ?? 1) <= rule.max, retryAfterSeconds: Math.max(1, Math.ceil((expiresAt.getTime() - now) / 1000)) };
  }

  middleware(name: string, rule: RateLimitRule): RequestHandler {
    return async (req, _res, next) => {
      const { allowed, retryAfterSeconds } = await this.hit(name, req.ip ?? "unknown", rule);
      if (!allowed) {
        throw new AppError("rate_limited", "Too many requests from this client; retry later", { retry_after_seconds: retryAfterSeconds }, {
          "Retry-After": String(retryAfterSeconds),
        });
      }
      next();
    };
  }
}

export async function purgeExpiredRateLimitCounters(db: Database, now = new Date()): Promise<number> {
  const { count } = await db.rateLimitCounter.deleteMany({ where: { expiresAt: { lt: now } } });
  return count;
}
