import { createHmac } from "node:crypto";
import { prisma } from "~/config/database";
import { env } from "~/config/env";
import { redis } from "~/config/redis";
import { AppError } from "./errors";

const COUNT = `local n = redis.call('INCR', KEYS[1])
if n == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end
return n`;

/** Keys contain emails and IP addresses, so Redis only ever sees a keyed hash of them. */
const hashed = (key: string) => `ridepro:limit:${createHmac("sha256", env.jwtSecret).update(key).digest("base64url")}`;

/**
 * Fixed-window rate limiter shared by all server instances. Counts in Redis, or in
 * PostgreSQL while Redis is unavailable, so limits are always enforced. One atomic step per check.
 */
export async function rateLimit(key: string, limit: number, windowSeconds: number) {
  const r = redis();
  let count = r ? await r.eval(COUNT, 1, hashed(key), windowSeconds).then(Number, () => null) : null;
  count ??= await countInPostgres(key, windowSeconds);
  return { allowed: count <= limit, remaining: Math.max(0, limit - count) };
}

async function countInPostgres(key: string, windowSeconds: number) {
  const rows = await prisma.$queryRaw<{ count: number }[]>`
    INSERT INTO "RateLimitBucket" ("key", "count", "windowStart")
    VALUES (${key}, 1, now())
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "RateLimitBucket"."windowStart" < now() - make_interval(secs => ${windowSeconds})
                     THEN 1 ELSE "RateLimitBucket"."count" + 1 END,
      "windowStart" = CASE WHEN "RateLimitBucket"."windowStart" < now() - make_interval(secs => ${windowSeconds})
                     THEN now() ELSE "RateLimitBucket"."windowStart" END
    RETURNING "count"`;
  return rows[0]?.count ?? 1;
}

export async function enforceRateLimit(key: string, limit: number, windowSeconds: number) {
  const r = await rateLimit(key, limit, windowSeconds);
  if (!r.allowed) throw new AppError("RATE_LIMITED", "Too many attempts. Please wait a moment and try again.");
}
