import { getTrainerProfileByUser } from "~/modules/trainer/trainer.service";
import { controller, ok, userOf } from "~/shared/http";
import { adminOverview, studentOverview, trainerOverview } from "./analytics.service";

/** Dashboard analytics for the caller's own role. */
export const overview = controller(async (req) => {
  const me = userOf(req);
  if (me.role === "ADMIN") return ok(await adminOverview());
  if (me.role === "TRAINER") return ok(await trainerOverview((await getTrainerProfileByUser(me.id)).id));
  return ok(await studentOverview(me.id));
});
