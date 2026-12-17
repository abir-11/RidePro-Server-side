import { timingSafeEqual } from "crypto";
import { sendDueReminders } from "~/services/bookings";
import { dispatchMessages } from "~/services/messaging";

// Call from a scheduler (e.g. every 15 minutes) with header: Authorization: Bearer <CRON_SECRET>
export async function POST(req: Request) {
  const secret = process.env.CRON_SECRET;
  const got = req.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  if (!secret || got.length !== secret.length || !timingSafeEqual(Buffer.from(got), Buffer.from(secret))) {
    return Response.json({ success: false, error: { code: "UNAUTHORIZED", message: "Unauthorized" } }, { status: 401 });
  }
  const sent = await sendDueReminders();
  const messages = await dispatchMessages();
  return Response.json({ success: true, data: { sent, messages } });
}
