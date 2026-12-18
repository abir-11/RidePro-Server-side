import { clientIp, handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { notFound } from "~/lib/errors";
import { prisma } from "~/lib/prisma";
import { editTrainer } from "~/services/accounts";
import { requireUser } from "~/lib/session";
import { adminTrainerSchema, trainerAdminSchema } from "~/lib/validations/misc";
import { notify } from "~/services/notifications";

export const PATCH = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const input = await parseJson(req, trainerAdminSchema);
  const t = await prisma.trainerProfile.findUnique({ where: { id: params.id } });
  if (!t) throw notFound("Trainer not found.");
  await prisma.trainerProfile.update({ where: { id: t.id }, data: { isSuspended: input.isSuspended ?? undefined, licenseVerified: input.licenseVerified ?? undefined } });
  if (input.isSuspended !== undefined && input.isSuspended !== t.isSuspended) {
    await audit({ actorId: admin.id, action: input.isSuspended ? "TRAINER_SUSPENDED" : "TRAINER_REINSTATED", targetType: "TrainerProfile", targetId: t.id, metadata: { reason: input.reason ?? null }, ipAddress: clientIp(req) });
    await notify({ userId: t.userId, type: "SYSTEM", title: input.isSuspended ? "Trainer profile suspended" : "Trainer profile reinstated", body: input.isSuspended ? `Your profile is hidden from students. ${input.reason ?? ""}`.trim() : "Your profile is visible to students again." });
  }
  if (input.licenseVerified !== undefined && input.licenseVerified !== t.licenseVerified) {
    await audit({ actorId: admin.id, action: "TRAINER_LICENSE_VERIFIED", targetType: "TrainerProfile", targetId: t.id, metadata: { verified: input.licenseVerified }, ipAddress: clientIp(req) });
  }
  return ok({ updated: true });
});

export const PUT = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  await editTrainer(admin, params.id, await parseJson(req, adminTrainerSchema), clientIp(req));
  return ok({ updated: true });
});
