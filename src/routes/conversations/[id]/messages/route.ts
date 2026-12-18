import { created, handler, parseJson } from "~/lib/api";
import { enforceRateLimit } from "~/lib/rate-limit";
import { requireUser } from "~/lib/session";
import { chatMessageSchema } from "~/lib/validations/misc";
import { sendMessage } from "~/services/chat";

export const POST = handler<{ id: string }>(async (req, { params }) => {
  const me = await requireUser(["USER", "TRAINER"]);
  await enforceRateLimit(`chat:${me.id}`, 30, 60);
  const { body } = await parseJson(req, chatMessageSchema);
  return created(await sendMessage(me, params.id, body));
});
