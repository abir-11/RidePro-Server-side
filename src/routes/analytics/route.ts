import { handler, ok } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { adminOverview, studentOverview, trainerOverview } from "~/services/analytics";
import { getTrainerProfileByUser } from "~/services/trainers";

/** Dashboard analytics for the caller's own role. */
export const GET = handler(async () => {
  const me = await requireUser();
  if (me.role === "ADMIN") return ok(await adminOverview());
  if (me.role === "TRAINER") return ok(await trainerOverview((await getTrainerProfileByUser(me.id)).id));
  return ok(await studentOverview(me.id));
});
