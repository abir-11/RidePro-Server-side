import { clientIp, handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { badRequest, notFound } from "~/lib/errors";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";
import { availabilityReplaceSchema } from "~/lib/validations/trainer";

/** Admin intervention: replace a trainer's weekly schedule. */
export const PUT = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const t = await prisma.trainerProfile.findUnique({ where: { id: params.id } });
  if (!t) throw notFound("Trainer not found.");
  const { rules } = await parseJson(req, availabilityReplaceSchema);
  for (let i = 0; i < rules.length; i++)
    for (let j = i + 1; j < rules.length; j++) {
      const a = rules[i]!, b = rules[j]!;
      if (a.dayOfWeek === b.dayOfWeek && a.startMinute < b.endMinute && b.startMinute < a.endMinute) throw badRequest("Two windows on the same day overlap.");
    }
  await prisma.$transaction([
    prisma.availability.deleteMany({ where: { trainerId: t.id } }),
    prisma.availability.createMany({ data: rules.map((r) => ({ ...r, trainerId: t.id, breakStartMinute: r.breakStartMinute ?? null, breakEndMinute: r.breakEndMinute ?? null })) }),
  ]);
  await audit({ actorId: admin.id, action: "AVAILABILITY_ADMIN_CHANGED", targetType: "TrainerProfile", targetId: t.id, metadata: { rules: rules.length }, ipAddress: clientIp(req) });
  return ok({ saved: rules.length });
});
