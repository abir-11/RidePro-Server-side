import { createApp } from "./app";
import { deliverQueuedEmail } from "./lib/email";
import { jobsReady, startJobs, stopJobs } from "./lib/jobs";
import { prisma } from "./lib/prisma";
import { closeRedis, startRedis } from "./lib/redis";
import { sendDueReminders } from "./services/bookings";
import { dispatchMessages } from "./services/messaging";
import { dispatchEmails } from "./services/mailer";
import { purgeExpiredAuth } from "./lib/auth";

const port = Number(process.env.PORT || 4000);
const host = process.env.HOST || "127.0.0.1";

// Connect now rather than during the first visitor's request.
startRedis();
void prisma.$connect().catch((e) => console.error("[database] not reachable yet:", (e as Error).name));

const server = createApp().listen(port, host, () => {
  console.log(`RidePro API listening on http://${host}:${port}`);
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
  await closeRedis();
  await prisma.$disconnect();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown());
process.on("SIGINT", () => void shutdown());
