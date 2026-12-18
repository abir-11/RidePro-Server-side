import { timingSafeEqual } from "crypto";
import { sendDueReminders } from "~/services/bookings";
import { dispatchMessages } from "~/services/messaging";
import { dispatchEmails } from "~/services/mailer";
import { purgeExpiredAuth } from "~/lib/auth";

// Reminders, waiting messages and emails, and clean-up. Call it from a scheduler, for example every
// 15 minutes, with the header Authorization: Bearer <CRON_SECRET>. Vercel Cron sends a GET request.
async function run(req: Request) {
  const secret = process.env.CRON_SECRET;
  const got = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  if (!secret || got.length !== secret.length || !timingSafeEqual(Buffer.from(got), Buffer.from(secret))) {
    return Response.json({ success: false, error: { code: "UNAUTHORIZED", message: "Unauthorized" } }, { status: 401 });
  }
  const sent = await sendDueReminders();
  const messages = await dispatchMessages();
  const emails = await dispatchEmails(50);
  await purgeExpiredAuth();
  return Response.json({ success: true, data: { sent, messages, emails } });
}

export { run as GET, run as POST };
