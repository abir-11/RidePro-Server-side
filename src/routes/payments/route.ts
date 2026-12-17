import { handler, ok } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { trainerEarnings } from "~/services/payments";
import { getTrainerProfileByUser } from "~/services/trainers";

/** Trainer earnings summary and transaction history for the signed-in trainer. */
export const GET = handler(async () => {
  const me = await requireUser(["TRAINER"]);
  const t = await getTrainerProfileByUser(me.id);
  return ok(await trainerEarnings(t.id));
});
