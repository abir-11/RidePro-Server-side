import net from "node:net";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Runs against a real Redis (docker compose up -d), in its own database number. The connection goes
 * through a small proxy that the tests cut and restore, so outages and reconnects are real.
 */
const TARGET = { host: "127.0.0.1", port: 6379, db: 15 };
const probe = new Redis({ ...TARGET, lazyConnect: true, retryStrategy: () => null, connectTimeout: 1000 });
probe.on("error", () => undefined);
const available = await probe.connect().then(() => true, () => false);

const sockets = new Set<net.Socket>();
let proxy: net.Server | undefined;
let port = 0;
async function restore() {
  proxy = net.createServer((c) => {
    const up = net.connect(TARGET.port, TARGET.host);
    for (const s of [c, up]) {
      sockets.add(s);
      s.on("error", () => undefined);
      s.on("close", () => (sockets.delete(s), c.destroy(), up.destroy()));
    }
    c.pipe(up).pipe(c);
  });
  await new Promise<void>((r) => proxy!.listen(port, "127.0.0.1", r));
  port = (proxy.address() as net.AddressInfo).port;
}
async function cut() {
  const closed = new Promise((r) => proxy!.close(r));
  sockets.forEach((s) => s.destroy());
  await closed;
}
const until = (fn: () => unknown, ms = 8000) => vi.waitFor(async () => expect(await fn()).toBeTruthy(), { timeout: ms, interval: 50 });

describe.skipIf(!available)("Redis layer", () => {
  let cache: typeof import("~/shared/cache");
  let redisLib: typeof import("~/config/redis");
  let jobs: typeof import("~/shared/jobs");
  let limits: typeof import("~/shared/rate-limit");

  beforeAll(async () => {
    await restore();
    process.env.REDIS_ENABLED = "true";
    process.env.REDIS_URL = `redis://127.0.0.1:${port}/${TARGET.db}`;
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    cache = await import("~/shared/cache");
    redisLib = await import("~/config/redis");
    jobs = await import("~/shared/jobs");
    limits = await import("~/shared/rate-limit");
    redisLib.startRedis();
    await until(() => redisLib.redis());
  });
  beforeEach(() => probe.flushdb());
  afterAll(async () => {
    await jobs.stopJobs();
    await redisLib.closeRedis();
    await cut();
    await probe.flushdb();
    probe.disconnect();
  });

  it("stores and returns values, and loads again after they expire", async () => {
    const load = vi.fn(async () => ({ n: load.mock.calls.length }));
    expect(await cache.cached("a", 1, ["Course"], load)).toEqual({ n: 1 });
    expect(await cache.cached("a", 1, ["Course"], load)).toEqual({ n: 1 });
    await new Promise((r) => setTimeout(r, 1200));
    expect(await cache.cached("a", 1, ["Course"], load)).toEqual({ n: 2 });
  });

  it("drops entries when a model they are built from is written, and only those", async () => {
    const course = vi.fn(async () => 1), area = vi.fn(async () => 1);
    const read = () => Promise.all([cache.cached("c", 60, ["Course"], course), cache.cached("ar", 60, ["Area"], area)]);
    await read();
    await cache.trackWrites(async () => {
      await cache.modelWritten("Course");
      await read(); // not invalidated yet: the write has not committed
      expect(course).toHaveBeenCalledTimes(1);
    });
    await read();
    expect(course).toHaveBeenCalledTimes(2);
    expect(area).toHaveBeenCalledTimes(1);
  });

  it("never keeps a value that was read before a write finished", async () => {
    let db = "old";
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = cache.cached("race", 60, ["Course"], async () => {
      const v = db;
      await gate;
      return v;
    });
    await new Promise((r) => setTimeout(r, 50));
    db = "new";
    await cache.modelWritten("Course");
    release();
    expect(await slow).toBe("old"); // that request started before the write
    expect(await cache.cached("race", 60, ["Course"], async () => db)).toBe("new");
  });

  it("runs one load for many simultaneous requests", async () => {
    const load = vi.fn(async () => (await new Promise((r) => setTimeout(r, 50)), "x"));
    const all = await Promise.all(Array.from({ length: 100 }, () => cache.cached("stampede", 60, ["Course"], load)));
    expect(new Set(all)).toEqual(new Set(["x"]));
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("does not cache errors", async () => {
    await expect(cache.cached("err", 60, ["Course"], () => Promise.reject(new Error("db down")))).rejects.toThrow("db down");
    expect(await cache.cached("err", 60, ["Course"], async () => "ok")).toBe("ok");
  });

  it("counts rate limits in Redis without storing the email or IP in the key", async () => {
    const key = "login:email:someone@example.com";
    const r = [];
    for (let i = 0; i < 4; i++) r.push((await limits.rateLimit(key, 3, 60)).allowed);
    expect(r).toEqual([true, true, true, false]);
    const keys = await probe.keys("*limit*");
    expect(keys).toHaveLength(1);
    expect(keys[0]).not.toContain("someone");
    expect(await probe.pttl(keys[0]!)).toBeGreaterThan(50_000);
  });

  it("encrypts queued emails, retries failures and sends each one once", async () => {
    const sent: string[] = [];
    let fail = true;
    const mail = { to: "a@example.com", subject: "Reset", text: "https://site/reset?token=SECRET" };
    const sealed = jobs.seal(mail);
    expect(Buffer.from(sealed, "base64").toString("latin1")).not.toContain("SECRET");
    expect(jobs.unseal(sealed)).toEqual(mail);

    const messages = vi.fn(async () => undefined);
    await jobs.startJobs({
      email: async (m) => {
        if (fail) throw new Error("provider down");
        sent.push(m.to);
      },
      messages,
      reminders: async () => undefined,
    });
    await until(() => jobs.jobsReady());
    expect(await jobs.queueEmail(mail)).toBe(true);
    await until(async () => ((await jobs.jobStatus()) as { counts?: { delayed?: number } }).counts?.delayed);
    const dump = await Promise.all((await probe.keys("ridepro:jobs:main:*")).map((k) => probe.hgetall(k).catch(() => ({}))));
    expect(JSON.stringify(dump)).not.toContain("SECRET");
    fail = false;
    const { Queue } = await import("bullmq");
    const q = new Queue("main", { connection: { ...TARGET }, prefix: "ridepro:jobs" });
    for (const j of await q.getDelayed()) if (j.name === "email") await j.promote();
    await until(() => sent.length);
    await new Promise((r) => setTimeout(r, 300));
    expect(sent).toEqual(["a@example.com"]);
    await jobs.queueMessages();
    await until(() => messages.mock.calls.length);
    await q.close();
  }, 20_000);

  it("keeps working while Redis is down, recovers by itself, and serves nothing stale afterwards", async () => {
    let db = 1;
    const read = () => cache.cached("outage", 60, ["Course"], async () => db);
    expect(await read()).toBe(1);

    await cut();
    await until(() => !redisLib.redis());
    db = 2;
    await cache.modelWritten("Course"); // this invalidation cannot reach Redis
    const t = performance.now();
    expect(await read()).toBe(2);
    expect(performance.now() - t).toBeLessThan(200);
    expect(await jobs.queueEmail({ to: "x", subject: "", text: "" })).toBe(false); // the caller then sends it directly

    await restore();
    await until(() => redisLib.redis());
    // The entry from before the outage is still in Redis, and must not be used.
    expect(await read()).toBe(2);
    await until(() => jobs.jobsReady());
  }, 20_000);
});
