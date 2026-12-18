import { handler, ok } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { removeMessage } from "~/services/chat";

/** Hides one chat message. Needs the moderation permission. */
export const DELETE = handler<{ id: string }>(async (_req, { params }) => {
  await removeMessage(await requireUser(["ADMIN"]), params.id);
  return ok({ removed: true });
});
