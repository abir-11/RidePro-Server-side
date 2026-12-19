import express, { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { validate } from "~/middlewares/validate.middleware";
import * as c from "./messaging.controller";
import { messageActionSchema } from "./messaging.validation";

/** WhatsApp and SMS messages. */
export const messagingRoutes = Router();

messagingRoutes.patch("/admin/messages/:id", requireAuth("ADMIN"), validate({ body: messageActionSchema }), c.actOnMessage);

/** Called by Meta, not by a browser. The signature covers the exact bytes, so this route reads the raw body. */
export const webhookRoutes = Router();

webhookRoutes.get("/webhooks/whatsapp", c.confirmWebhook);
webhookRoutes.post("/webhooks/whatsapp", express.raw({ type: () => true, limit: "12mb" }), c.receiveWebhook);
