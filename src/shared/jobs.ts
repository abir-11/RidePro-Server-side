import { Queue, UnrecoverableError, Worker } from "bullmq";
import type { Redis } from "ioredis";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { env } from "~/config/env";
import { connectRedis } from "~/config/redis";
import type { Mail } from "~/modules/email/email.service";

/**
 * Background jobs (BullMQ). PostgreSQL still holds all the state: WhatsApp and SMS messages wait in
 * MessageDelivery and reminders are marked on the booking, so running a job twice, or losing Redis,
 * never loses or repeats one. Only emails live in the queue itself.
 */

const PREFIX = "ridepro:jobs";

type Handlers = { email: (mail: Mail, jobId: string) => Promise<void>; messages: () => Promise<unknown>; reminders: () => Promise<unknown> };

type JobName = keyof Handlers;

let queue: Queue | undefined;

let worker: Worker | undefined;

let connections: Redis[] = [];

const ready = () => connections.length > 0 && connections.every((c) => c.status === "ready");

// Emails carry password-reset and verification links, so they are encrypted while they wait in Redis.
const mailKey = () => createHash("sha256").update(`ridepro-jobs:${env.jwtSecret}`).digest();

export function seal(value: unknown): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", mailKey(), iv);
  const body = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString("base64");
}

export function unseal<T>(sealed: string): T {
  const b = Buffer.from(sealed, "base64");
  const d = createDecipheriv("aes-256-gcm", mailKey(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8")) as T;
}

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Queue timed out")), ms).unref())]);

/** Adds a job. Returns false when the queue cannot take it, so the caller does the work itself. */
async function add(name: JobName, data: object, opts: object): Promise<boolean> {
  if (!queue || !ready()) return false;
  try {
    await withTimeout(queue.add(name, data, opts), 2_000);
    return true;
  } catch (e) {
    console.error(`[jobs] could not queue ${name}`, (e as Error).message);
    return false;
  }
}

const KEEP = { removeOnComplete: { count: 100 }, removeOnFail: { age: 7 * 86_400, count: 500 } };

/** Five attempts over about 8 minutes. The job id doubles as the provider's idempotency key. */
export const queueEmail = (mail: Mail) =>
  add("email", { sealed: seal(mail) }, { jobId: randomUUID(), attempts: 5, backoff: { type: "exponential", delay: 30_000 }, removeOnComplete: true, removeOnFail: KEEP.removeOnFail });

/** Sends waiting messages soon. Requests made while one is already waiting are merged into it. */
export const queueMessages = () => add("messages", {}, { ...KEEP, deduplication: { id: "messages" } });

export const jobsReady = ready;

/** Starts the worker and the schedules. Any number of API servers can run this: each job runs once. */
export async function startJobs(handlers: Handlers) {
  if (!env.redis.enabled || queue) return;
  const producer = connectRedis("jobs");
  // Workers hold a blocking connection, which BullMQ requires to retry forever.
  const consumer = connectRedis("worker", { maxRetriesPerRequest: null, enableOfflineQueue: true });
  connections = [producer, consumer];
  queue = new Queue("main", { connection: producer, prefix: PREFIX });
  queue.on("error", () => undefined); // connection problems are already logged by connectRedis
  worker = new Worker(
    "main",
    async (job) => {
      if (job.name === "email") return handlers.email(unseal<Mail>((job.data as { sealed: string }).sealed), job.id!);
      if (job.name === "messages") {
        // From here on, a new message needs a new job: this one may already have read the list.
        await queue?.removeDeduplicationKey("messages");
        return void (await handlers.messages());
      }
      if (job.name === "reminders") return void (await handlers.reminders());
      throw new UnrecoverableError(`Unknown job ${job.name}`);
    },
    { connection: consumer, prefix: PREFIX, concurrency: 5 },
  );
  worker.on("error", () => undefined);
  worker.on("failed", (job, err) => {
    const final = !job || err instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1);
    console.error(`[jobs] ${job?.name} ${job?.id} failed${final ? " for good" : ", will retry"}: ${err.message}`);
  });

  const q = queue;
  const schedule = async () => {
    await q.upsertJobScheduler("messages-every-minute", { every: 60_000 }, { name: "messages", opts: KEEP });
    await q.upsertJobScheduler("reminders-every-15-minutes", { every: 15 * 60_000 }, { name: "reminders", opts: { ...KEEP, attempts: 3, backoff: { type: "exponential", delay: 10_000 } } });
  };
  // Also after a reconnect, in case Redis came back empty.
  const onReady = () => void schedule().catch((e) => console.error("[jobs] scheduling failed", (e as Error).message));
  producer.on("ready", onReady);
  if (producer.status === "ready") onReady();
}

/** Lets running jobs finish, then disconnects. */
export async function stopJobs() {
  const open = ready();
  await withTimeout(Promise.allSettled([worker?.close(!open), queue?.close()]), 10_000).catch(() => undefined);
  connections.forEach((c) => c.disconnect());
  connections = [];
  queue = worker = undefined;
}

/** For the admin status endpoint. Never includes job data. */
export async function jobStatus() {
  if (!queue || !ready()) return { available: false as const };
  const [counts, failed] = await withTimeout(Promise.all([queue.getJobCounts("waiting", "active", "delayed", "completed", "failed"), queue.getFailed(0, 19)]), 3_000);
  return { available: true as const, counts, failed: failed.map((j) => ({ id: j.id, name: j.name, attempts: j.attemptsMade, reason: j.failedReason, at: j.finishedOn ? new Date(j.finishedOn) : null })) };
}

export async function retryFailedJobs(): Promise<boolean> {
  if (!queue || !ready()) return false;
  await queue.retryJobs({ state: "failed" });
  return true;
}
