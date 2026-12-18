import { z } from "zod";
import { clientIp, handler, ok, parseJson, parseQuery } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { optionalId } from "~/lib/validations/common";
import { adminReadConversation, setConversationClosed } from "~/services/chat";

/** Needs the moderation permission. Every visit is written to the audit log. */
export const GET = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  return ok(await adminReadConversation(admin, params.id, clientIp(req), parseQuery(req, z.object({ before: optionalId })).before));
});

export const PATCH = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const { closed } = await parseJson(req, z.object({ closed: z.boolean() }));
  await setConversationClosed(admin, params.id, closed);
  return ok({ closed });
});
