import { createApp } from "./app";
import { prisma } from "./config/database";
import { env } from "./config/env";
import { closeMailer } from "./config/mailer";
import { closeRedis, startRedis } from "./config/redis";
import { purgeExpiredAuth } from "./modules/auth/session.service";
import { deliverQueuedEmail, dispatchEmails } from "./modules/email/email.service";
import { dispatchMessages } from "./modules/messaging/messaging.service";
import { sendDueReminders } from "./modules/train/train.service";
import { jobsReady, startJobs, stopJobs } from "./shared/jobs";

// Connect now rather than during the first visitor's request.
startRedis();
void prisma.$connect().catch((e) => console.error("[database] not reachable yet:", (e as Error).name));

const server = createApp().listen(env.port, env.host, () => {
  console.log(`RidePro API listening on http://${env.host}:${env.port}`);
});

// Background work: outgoing WhatsApp/SMS every minute, session reminders every 15 minutes, queued emails.
void startJobs({ email: deliverQueuedEmail, messages: () => dispatchMessages(), reminders: () => sendDueReminders() }).catch((e) => console.error("[jobs] not started:", (e as Error).message));

// Without Redis the same work runs on plain timers. It is safe to run alongside the queue,
// POST /api/cron/reminders and other processes, because every row is claimed before it is sent.
function every(minutes: number, name: string, job: () => Promise<unknown>) {
  setInterval(() => {
    if (!jobsReady()) void job().catch((e) => console.error(`[${name}]`, (e as Error).message));
  }, minutes * 60_000).unref();
}
every(1, "messages", () => dispatchMessages());
every(15, "reminders", () => sendDueReminders());

// These two always run here: the rows live in PostgreSQL and are claimed before use.
setInterval(() => void dispatchEmails().catch((e) => console.error("[emails]", (e as Error).message)), 60_000).unref();
setInterval(() => void purgeExpiredAuth().catch((e) => console.error("[auth]", (e as Error).message)), 3600_000).unref();

// Finish open requests and running jobs before exiting.
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  setTimeout(() => process.exit(1), 15_000).unref();
  const closed = new Promise((r) => server.close(r));
  server.closeIdleConnections();
  await stopJobs();
  await closed;
  closeMailer();
  await closeRedis();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
