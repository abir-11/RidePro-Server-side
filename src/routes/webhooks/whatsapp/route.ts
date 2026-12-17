import { createHash, timingSafeEqual } from "crypto";
import { env } from "~/lib/env";
import { applyWhatsAppReceipts, verifyWebhookSignature } from "~/services/messaging";

const same = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

/** Meta calls this once to confirm the webhook address. */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const { verifyToken } = env.whatsapp;
  if (!verifyToken || q.get("hub.mode") !== "subscribe" || !same(q.get("hub.verify_token") ?? "", verifyToken)) return new Response(null, { status: 403 });
  return new Response(q.get("hub.challenge") ?? "", { headers: { "Content-Type": "text/plain; charset=utf-8", "X-Content-Type-Options": "nosniff" } });
}

/** Delivery receipts. No browser session here: the HMAC signature over the raw body is the authentication. */
export async function POST(req: Request) {
  const raw = Buffer.from(await req.arrayBuffer());
  if (!verifyWebhookSignature(raw, req.headers.get("x-hub-signature-256"))) return new Response(null, { status: 401 });
  let payload: unknown;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    return new Response(null, { status: 400 });
  }
  await applyWhatsAppReceipts(payload as never);
  return new Response(null, { status: 200 });
}
