import { z } from "zod";
import { handler, ok, parseQuery } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { optionalId } from "~/lib/validations/common";
import { getConversation } from "~/services/chat";

/** Messages of one conversation, newest page first. `before` loads older ones. */
export const GET = handler<{ id: string }>(async (req, { params }) => {
  const me = await requireUser(["USER", "TRAINER"]);
  return ok(await getConversation(me, params.id, parseQuery(req, z.object({ before: optionalId })).before));
});
