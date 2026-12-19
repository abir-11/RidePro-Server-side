import { Redis, type RedisOptions } from "ioredis";
import { env } from "./env";

/**
 * Redis is an optional speed layer. PostgreSQL stays the source of truth, so every caller
 * must work when redis() returns null or a command fails.
 */

const base: RedisOptions = {
  connectTimeout: 5_000,
  // Keep trying for as long as the server runs, at most 5 seconds apart.
  retryStrategy: (times) => Math.min(times * 200, 5_000),
  // Managed services fail over by making the old primary read-only: reconnect to find the new one.
  reconnectOnError: (err) => err.message.startsWith("READONLY"),
};

/** Opens a connection. Commands fail at once while it is down instead of holding up requests. */
export function connectRedis(name: string, options: RedisOptions = {}): Redis {
  const r = new Redis(env.redis.url, { ...base, enableOfflineQueue: false, maxRetriesPerRequest: 1, ...options });
  let down = false;
  r.on("error", (err: Error) => {
    if (!down) console.error(`[redis:${name}] unavailable, continuing without it: ${(err as NodeJS.ErrnoException).code ?? err.name}`);
    down = true;
  });
  r.on("ready", () => {
    console.info(`[redis:${name}] ${down ? "reconnected" : "connected"}`);
    down = false;
  });
  return r;
}

let shared: Redis | undefined;

/** Opens the shared connection at startup, so the first visitor does not wait for it. */
export function startRedis() {
  if (env.redis.enabled) shared ??= connectRedis("cache", { commandTimeout: 500 });
}

/** The shared connection, or null while Redis is switched off or not connected. */
export function redis(): Redis | null {
  startRedis();
  return shared?.status === "ready" ? shared : null;
}

export async function closeRedis() {
  const r = shared;
  shared = undefined;
  if (r) await r.quit().catch(() => r.disconnect());
}
