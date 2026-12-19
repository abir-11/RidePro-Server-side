import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { env } from "~/config/env";
import { redis } from "~/config/redis";

/**
 * Read-through cache for data that is shown, never for data a booking or payment decision is
 * based on: those always read PostgreSQL.
 *
 * Every entry names the database models it is built from, and each model has a version in Redis.
 * Writing to a model changes its version (see prisma.ts), so all entries built from it stop being
 * used at once. Reading the version before the database also means that a slow read that started
 * before a write can never put old data back.
 */

/** Models that cached data may be built from. cached() accepts no others, so writes to them are always noticed. */
const MODELS = [
  "User", "Division", "District", "Area", "CourseCategory", "Course", "TrainerProfile", "TrainerLocation", "TrainerCourse",
  "Availability", "AvailabilitySlot", "TrainerApplication", "Booking", "Review", "Payment", "AuditLog", "PlatformSetting",
  "RefreshSession", "Bike",
] as const;

export type Model = (typeof MODELS)[number];

const PREFIX = "ridepro:cache:";

const versionKey = (m: Model) => `${PREFIX}v:${m}`;

const LOCK_MS = 5_000;

const WAIT_MS = 1_500;

export const cacheStats = { hits: 0, misses: 0, bypassed: 0, errors: 0 };

const inflight = new Map<string, Promise<unknown>>();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ───────────────────────── Invalidation ─────────────────────────

const touched = new AsyncLocalStorage<Set<Model>>();

/** Versions that could not be changed because Redis was down. Nothing is read from the cache until they are. */
const pending = new Set<Model>();

async function flushPending(): Promise<boolean> {
  if (!pending.size) return true;
  const r = redis();
  if (!r) return false;
  const models = [...pending];
  try {
    await r.mset(Object.fromEntries(models.map((m) => [versionKey(m), randomUUID()])));
    models.forEach((m) => pending.delete(m));
    return true;
  } catch {
    cacheStats.errors++;
    // Another write may have cleared them meanwhile. Changing a version twice is harmless.
    models.forEach((m) => pending.add(m));
    return false;
  }
}

async function invalidate(models: Iterable<Model>) {
  if (!env.redis.enabled) return;
  for (const m of models) pending.add(m);
  await flushPending();
}

/**
 * Collects the models written during `fn` and invalidates them when it ends, after its
 * transactions have committed and before the response is sent.
 */
export async function trackWrites<T>(fn: () => Promise<T>): Promise<T> {
  const models = new Set<Model>();
  try {
    return await touched.run(models, fn);
  } finally {
    if (models.size) await invalidate(models);
  }
}

/** Called for every write that goes through Prisma. */
export async function modelWritten(name: string) {
  const model = MODELS.find((m) => m === name);
  if (!model) return;
  const set = touched.getStore();
  if (set) set.add(model);
  else await invalidate([model]);
}

// ───────────────────────── Reading ─────────────────────────

/**
 * Returns the cached value for `name`, or runs `load` and stores it. Values pass through JSON,
 * so dates arrive as ISO strings: use this for data that goes straight into a response.
 * Private data must have its owner's id in `name`.
 */
export async function cached<T>(name: string, ttlSeconds: number, models: Model[], load: () => Promise<T>): Promise<T> {
  const r = redis();
  if (!r || !(await flushPending())) {
    cacheStats.bypassed++;
    return load();
  }
  let key: string;
  try {
    const versions = await r.mget(models.map(versionKey));
    key = `${PREFIX}${name}:${versions.map((v) => v?.slice(0, 8) ?? "0").join(".")}`;
    const hit = await r.get(key);
    if (hit !== null) {
      cacheStats.hits++;
      return JSON.parse(hit) as T;
    }
  } catch {
    cacheStats.errors++;
    return load();
  }
  cacheStats.misses++;
  // Many requests for the same missing entry share one database read.
  let p = inflight.get(key) as Promise<T> | undefined;
  if (!p) {
    p = fill(key, ttlSeconds, load).finally(() => inflight.delete(key));
    inflight.set(key, p);
  }
  return p;
}

async function fill<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
  const lock = `${key}:lock`;
  // Across several API servers, one fills the entry and the others wait briefly for it.
  const first = await redis()?.set(lock, "1", "PX", LOCK_MS, "NX").catch(() => "OK");
  if (first === null) {
    for (let waited = 0; waited < WAIT_MS; waited += 50) {
      await sleep(50);
      const v = await redis()?.get(key).catch(() => null);
      if (v) return JSON.parse(v) as T;
    }
  }
  try {
    const json = JSON.stringify(await load());
    // Up to 10% shorter at random, so entries written together do not all expire together.
    const ttl = Math.max(1, Math.round(ttlSeconds * (1 - Math.random() * 0.1)));
    await redis()?.set(key, json, "EX", ttl).catch(() => void cacheStats.errors++);
    return JSON.parse(json) as T;
  } finally {
    if (first === "OK") await redis()?.del(lock).catch(() => undefined);
  }
}
