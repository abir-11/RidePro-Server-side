import { prisma } from "~/config/database";
import { env } from "~/config/env";
import { redis, startRedis } from "~/config/redis";
import { migrations } from "~/migrations.gen";
import { purgeExpiredAuth } from "~/modules/auth/session.service";
import { dispatchEmails } from "~/modules/email/email.service";
import { dispatchMessages } from "~/modules/messaging/messaging.service";
import { sendDueReminders } from "~/modules/train/train.service";
import { cacheStats } from "~/shared/cache";
import { conflict } from "~/shared/errors";
import { jobStatus, retryFailedJobs } from "~/shared/jobs";
import pkg from "../../../package.json";

export const VERSION: string = pkg.version;

type Status = "up" | "down" | "disabled";

/** Resolves to the promise's result, or rejects after ms milliseconds. */
function within<T>(ms: number, p: Promise<T>): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms).unref())]);
}

async function database(): Promise<{ status: Status; latencyMs?: number; error?: string; pendingMigrations?: number }> {
  const t = Date.now();
  try {
    await within(5_000, prisma.$queryRaw`SELECT 1`);
    const latencyMs = Date.now() - t;
    // Code that is newer than the database fails on every missing table or column.
    const applied = await within(5_000, prisma.$queryRaw<{ name: string }[]>`SELECT migration_name AS name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`);
    const done = new Set(applied.map((m) => m.name));
    const pending = migrations.filter((m) => !done.has(m));
    if (pending.length) console.error("[health] the database is missing migrations", pending);
    return { status: "up", latencyMs, pendingMigrations: pending.length };
  } catch (e) {
    // Only the error's class name: a message can contain the connection string's host or user.
    return { status: "down", error: (e as Error).name };
  }
}

async function cache(): Promise<{ status: Status; latencyMs?: number; error?: string }> {
  if (!env.redis.enabled) return { status: "disabled" };
  startRedis();
  // A fresh serverless instance may still be connecting: give it a moment.
  for (let i = 0; i < 20 && !redis(); i++) await new Promise((r) => setTimeout(r, 100));
  const r = redis();
  if (!r) return { status: "down", error: "not connected" };
  const t = Date.now();
  try {
    await within(2_000, r.ping());
    return { status: "up", latencyMs: Date.now() - t };
  } catch (e) {
    return { status: "down", error: (e as Error).name };
  }
}

/** Database and Redis connectivity. Redis is optional, so only the database decides success: reachable, and not behind the code. */
export async function checkHealth() {
  const [db, rd] = await Promise.all([database(), cache()]);
  const success = db.status === "up" && !db.pendingMigrations;
  return {
    success,
    message: success ? "RidePro API is healthy" : db.status === "up" ? "The database needs an update (npm run db:deploy)" : "Database is not reachable",
    version: VERSION,
    environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development",
    timestamp: new Date().toISOString(),
    services: { database: db, redis: rd },
  };
}

/** Cache and background-job health. Counters are for this server process since it started. */
export async function systemStatus() {
  const lookups = cacheStats.hits + cacheStats.misses;
  const jobs = await jobStatus().catch(() => ({ available: false as const }));
  return { redis: { enabled: env.redis.enabled, connected: !!redis() }, cache: { ...cacheStats, hitRate: lookups ? Math.round((cacheStats.hits / lookups) * 1000) / 10 : null }, jobs };
}

/** Puts every failed job back in the queue. */
export async function retryJobs() {
  if (!(await retryFailedJobs())) throw conflict("Background jobs are not available right now.");
}

/** Reminders, waiting messages and emails, and clean-up. */
export async function runScheduledWork() {
  const sent = await sendDueReminders();
  const messages = await dispatchMessages();
  const emails = await dispatchEmails(50);
  await purgeExpiredAuth();
  return { sent, messages, emails };
}
