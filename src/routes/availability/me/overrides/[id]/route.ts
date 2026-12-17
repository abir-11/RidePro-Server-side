import { handler, ok } from "~/lib/api";
import { prisma } from "~/lib/prisma";
import { notFound } from "~/lib/errors";
import { requireUser } from "~/lib/session";
import { getTrainerProfileByUser } from "~/services/trainers";

export const DELETE = handler<{ id: string }>(async (_req, { params }) => {
  const me = await requireUser(["TRAINER"]);
  const t = await getTrainerProfileByUser(me.id);
  const r = await prisma.availabilitySlot.deleteMany({ where: { id: params.id, trainerId: t.id } });
  if (r.count === 0) throw notFound("Override not found.");
  return ok({ removed: true });
});
