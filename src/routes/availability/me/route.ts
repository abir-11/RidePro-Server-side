import { handler, ok, parseJson } from "~/lib/api";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";
import { availabilityReplaceSchema } from "~/lib/validations/trainer";
import { getTrainerProfileByUser } from "~/services/trainers";
import { badRequest } from "~/lib/errors";

export const GET = handler(async () => {
  const me = await requireUser(["TRAINER"]);
  const t = await getTrainerProfileByUser(me.id);
  const [rules, overrides] = await Promise.all([
    prisma.availability.findMany({ where: { trainerId: t.id }, orderBy: [{ dayOfWeek: "asc" }, { startMinute: "asc" }] }),
    prisma.availabilitySlot.findMany({ where: { trainerId: t.id, date: { gte: new Date(Date.now() - 86400_000) } }, orderBy: { date: "asc" } }),
  ]);
  return ok({ rules, overrides });
});

/** Replaces the trainer's weekly schedule. Existing bookings are kept. */
export const PUT = handler(async (req) => {
  const me = await requireUser(["TRAINER"]);
  const t = await getTrainerProfileByUser(me.id);
  const { rules } = await parseJson(req, availabilityReplaceSchema);
  for (let i = 0; i < rules.length; i++)
    for (let j = i + 1; j < rules.length; j++) {
      const a = rules[i]!, b = rules[j]!;
      if (a.dayOfWeek === b.dayOfWeek && a.startMinute < b.endMinute && b.startMinute < a.endMinute) {
        throw badRequest("Two time windows on the same day overlap. Please adjust them.");
      }
    }
  await prisma.$transaction([
    prisma.availability.deleteMany({ where: { trainerId: t.id } }),
    prisma.availability.createMany({ data: rules.map((r) => ({ ...r, trainerId: t.id, breakStartMinute: r.breakStartMinute ?? null, breakEndMinute: r.breakEndMinute ?? null })) }),
  ]);
  return ok({ saved: rules.length });
});
