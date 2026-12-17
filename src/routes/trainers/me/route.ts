import { handler, ok, parseJson } from "~/lib/api";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";
import { trainerProfileSchema } from "~/lib/validations/trainer";
import { getTrainerProfileByUser } from "~/services/trainers";

export const GET = handler(async () => {
  const me = await requireUser(["TRAINER"]);
  const t = await prisma.trainerProfile.findUniqueOrThrow({
    where: { userId: me.id },
    include: {
      locations: { include: { area: { include: { district: true } } } },
      courses: { include: { course: true } },
    },
  });
  return ok(t);
});

export const PATCH = handler(async (req) => {
  const me = await requireUser(["TRAINER"]);
  const t = await getTrainerProfileByUser(me.id);
  const input = await parseJson(req, trainerProfileSchema);
  return ok(await prisma.trainerProfile.update({ where: { id: t.id }, data: input }));
});
