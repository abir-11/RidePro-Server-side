import { clientIp, handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { badRequest, notFound } from "~/lib/errors";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";
import { userStatusSchema } from "~/lib/validations/misc";
import { notify } from "~/services/notifications";
import { safeUserSelect } from "~/services/users";
import { bookingInclude } from "~/services/bookings";

export const GET = handler<{ id: string }>(async (_req, { params }) => {
  await requireUser(["ADMIN"]);
  const user = await prisma.user.findUnique({
    where: { id: params.id },
    select: { ...safeUserSelect, lastLoginAt: true, profile: { include: { preferredArea: true } }, trainerProfile: { select: { id: true, slug: true } } },
  });
  if (!user) throw notFound("User not found.");
  const bookings = await prisma.booking.findMany({ where: { userId: user.id }, include: bookingInclude, orderBy: { startAt: "desc" }, take: 50 });
  return ok({ user, bookings });
});

export const PATCH = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const { status, reason } = await parseJson(req, userStatusSchema);
  if (params.id === admin.id) throw badRequest("You cannot change your own account status.");
  const user = await prisma.user.findUnique({ where: { id: params.id } });
  if (!user) throw notFound("User not found.");
  if (user.role === "ADMIN") throw badRequest("Administrator accounts cannot be suspended here.");
  await prisma.user.update({ where: { id: user.id }, data: { status } });
  await audit({ actorId: admin.id, action: status === "SUSPENDED" ? "USER_SUSPENDED" : "USER_ACTIVATED", targetType: "User", targetId: user.id, metadata: { reason: reason ?? null, from: user.status }, ipAddress: clientIp(req) });
  if (status === "ACTIVE") await notify({ userId: user.id, type: "SYSTEM", title: "Account reactivated", body: "Your RidePro account is active again." });
  return ok({ id: user.id, status });
});
