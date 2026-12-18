import pkg from "../../package.json";
import { env } from "./env";
import { prisma } from "./prisma";
import { redis, startRedis } from "./redis";

export const VERSION: string = pkg.version;

type Status = "up" | "down" | "disabled";

/** Resolves to the promise's result, or rejects after ms milliseconds. */
function within<T>(ms: number, p: Promise<T>): Promise<T> {
  return Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timeout")), ms).unref())]);
}

async function database(): Promise<{ status: Status; latencyMs?: number; error?: string }> {
  const t = Date.now();
  try {
    await within(5_000, prisma.$queryRaw`SELECT 1`);
    return { status: "up", latencyMs: Date.now() - t };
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

/** Database and Redis connectivity. Redis is optional, so only the database decides success. */
export async function checkHealth() {
  const [db, rd] = await Promise.all([database(), cache()]);
  return {
    success: db.status === "up",
    message: db.status === "up" ? "RidePro API is healthy" : "Database is not reachable",
    version: VERSION,
    environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development",
    timestamp: new Date().toISOString(),
    services: { database: db, redis: rd },
  };
}
