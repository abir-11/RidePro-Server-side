import { handler, ok } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { getTrainerProfileByUser, removeTrainerLocation } from "~/services/trainers";

export const DELETE = handler<{ id: string }>(async (_req, { params }) => {
  const me = await requireUser(["TRAINER"]);
  const t = await getTrainerProfileByUser(me.id);
  await removeTrainerLocation(t.id, params.id);
  return ok({ removed: true });
});
