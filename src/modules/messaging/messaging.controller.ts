import { createHash, timingSafeEqual } from "node:crypto";
import { env } from "~/config/env";
import { bodyOf, controller, empty, file, ok, rawQuery, userOf } from "~/shared/http";
import * as messaging from "./messaging.service";
import type { messageActionSchema } from "./messaging.validation";

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Meta calls this once to confirm the webhook address. */
export const confirmWebhook = controller(async (req) => {
  const q = rawQuery(req);
  const { verifyToken } = env.whatsapp;
  if (!verifyToken || q["hub.mode"] !== "subscribe" || !timingSafeEqual(digest(q["hub.verify_token"] ?? ""), digest(verifyToken))) return empty(403);
  return file(q["hub.challenge"] ?? "", "text/plain; charset=utf-8", {});
});

/** Delivery receipts. No browser session here: the HMAC signature over the raw body is the authentication. */
export const receiveWebhook = controller(async (req) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!messaging.verifyWebhookSignature(raw, req.get("x-hub-signature-256") ?? null)) return empty(401);
  let payload: unknown;
  try {
    payload = JSON.parse(raw.toString("utf8"));
  } catch {
    return empty(400);
  }
  await messaging.applyWhatsAppReceipts(payload as never);
  return empty(200);
});

export const actOnMessage = controller(async (req) => {
  const { action } = bodyOf<typeof messageActionSchema>(req);
  if (action === "retry") await messaging.retryMessage(userOf(req), req.params.id!);
  else await messaging.markSentManually(userOf(req), req.params.id!);
  return ok({ updated: true });
});
