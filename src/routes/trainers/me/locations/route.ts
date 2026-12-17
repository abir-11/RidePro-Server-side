import { created, handler, parseJson } from "~/lib/api";
import { requireUser } from "~/lib/session";
import { trainerLocationSchema } from "~/lib/validations/trainer";
import { addTrainerLocation, getTrainerProfileByUser } from "~/services/trainers";

export const POST = handler(async (req) => {
  const me = await requireUser(["TRAINER"]);
  const t = await getTrainerProfileByUser(me.id);
  const { areaId, meetingPoint } = await parseJson(req, trainerLocationSchema);
  return created(await addTrainerLocation(t.id, areaId, meetingPoint));
});
