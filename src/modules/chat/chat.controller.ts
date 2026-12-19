import { clientIp } from "~/shared/client-ip";
import { bodyOf, controller, created, ok, queryOf, userOf } from "~/shared/http";
import type { beforeQuerySchema } from "~/shared/validation";
import * as chat from "./chat.service";
import type { chatMessageSchema, conversationStateSchema, openConversationSchema } from "./chat.validation";

export const list = controller(async (req) => ok(await chat.listConversations(userOf(req))));

/** Opens the conversation of one of the caller's bookings. */
export const open = controller(async (req) => created(await chat.openConversation(userOf(req), bodyOf<typeof openConversationSchema>(req).bookingId)));

export const unread = controller(async (req) => ok({ unread: await chat.unreadMessages(userOf(req)) }));

/** Messages of one conversation, newest page first. `before` loads older ones. */
export const get = controller(async (req) => ok(await chat.getConversation(userOf(req), req.params.id!, queryOf<typeof beforeQuerySchema>(req).before)));

export const send = controller(async (req) => created(await chat.sendMessage(userOf(req), req.params.id!, bodyOf<typeof chatMessageSchema>(req).body)));

// ───────────────────────── For administrators with the moderation permission ─────────────────────────

/** Every visit is written to the audit log. */
export const adminRead = controller(async (req) => ok(await chat.adminReadConversation(userOf(req), req.params.id!, clientIp(req), queryOf<typeof beforeQuerySchema>(req).before)));

export const setClosed = controller(async (req) => {
  const { closed } = bodyOf<typeof conversationStateSchema>(req);
  await chat.setConversationClosed(userOf(req), req.params.id!, closed);
  return ok({ closed });
});

export const removeMessage = controller(async (req) => {
  await chat.removeMessage(userOf(req), req.params.id!);
  return ok({ removed: true });
});
