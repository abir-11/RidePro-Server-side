import { handler, ok, parseJson } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { messageActionSchema } from "~/lib/validations/misc";
import { markSentManually, retryMessage } from "~/services/messaging";

export const PATCH = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const { action } = await parseJson(req, messageActionSchema);
  if (action === "retry") await retryMessage(admin, params.id);
  else await markSentManually(admin, params.id);
  return ok({ updated: true });
});
