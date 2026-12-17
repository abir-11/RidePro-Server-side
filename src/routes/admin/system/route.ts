import { handler, ok } from "~/lib/api";
import { cacheStats } from "~/lib/cache";
import { env } from "~/lib/env";
import { conflict } from "~/lib/errors";
import { jobStatus, retryFailedJobs } from "~/lib/jobs";
import { redis } from "~/lib/redis";
import { requireUser } from "~/lib/session";

/** Cache and background-job health. Counters are for this server process since it started. */
export const GET = handler(async () => {
  await requireUser(["ADMIN"]);
  const lookups = cacheStats.hits + cacheStats.misses;
  const jobs = await jobStatus().catch(() => ({ available: false as const }));
  return ok({ redis: { enabled: env.redis.enabled, connected: !!redis() }, cache: { ...cacheStats, hitRate: lookups ? Math.round((cacheStats.hits / lookups) * 1000) / 10 : null }, jobs }, undefined, 200, { "Cache-Control": "private, no-store" });
});

/** Puts every failed job back in the queue. */
export const POST = handler(async () => {
  await requireUser(["ADMIN"]);
  if (!(await retryFailedJobs())) throw conflict("Background jobs are not available right now.");
  return ok({ retried: true });
});
