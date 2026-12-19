import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { limitByUser } from "~/middlewares/rate-limit.middleware";
import { validate } from "~/middlewares/validate.middleware";
import { beforeQuerySchema } from "~/shared/validation";
import * as c from "./chat.controller";
import { chatMessageSchema, conversationStateSchema, openConversationSchema } from "./chat.validation";

export const chatRoutes = Router();

chatRoutes.get("/conversations", requireAuth("USER", "TRAINER"), c.list);
chatRoutes.post("/conversations", requireAuth("USER", "TRAINER"), validate({ body: openConversationSchema }), c.open);
chatRoutes.get("/conversations/unread", requireAuth(), c.unread);
chatRoutes.get("/conversations/:id", requireAuth("USER", "TRAINER"), validate({ query: beforeQuerySchema }), c.get);
chatRoutes.post("/conversations/:id/messages", requireAuth("USER", "TRAINER"), limitByUser("chat", 30, 60), validate({ body: chatMessageSchema }), c.send);

chatRoutes.get("/admin/conversations/:id", requireAuth("ADMIN"), validate({ query: beforeQuerySchema }), c.adminRead);
chatRoutes.patch("/admin/conversations/:id", requireAuth("ADMIN"), validate({ body: conversationStateSchema }), c.setClosed);
chatRoutes.delete("/admin/chat-messages/:id", requireAuth("ADMIN"), c.removeMessage);
