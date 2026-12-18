import { clientIp, handler, ok } from "~/lib/api";
import { audit } from "~/lib/audit";
import { notFound } from "~/lib/errors";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";

/** Takes an announcement back: it also disappears from everyone's notifications. */
export const DELETE = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const a = await prisma.announcement.findUnique({ where: { id: params.id } });
  if (!a) throw notFound("Announcement not found.");
  await prisma.$transaction(async (tx) => {
    // Notifications carry no announcement id. They are written in the same transaction, so the text and the time identify them.
    await tx.notification.deleteMany({ where: { type: "ANNOUNCEMENT", title: a.title, body: a.body, createdAt: { gte: new Date(a.createdAt.getTime() - 60_000), lte: new Date(a.createdAt.getTime() + 60_000) } } });
    await tx.announcement.delete({ where: { id: a.id } });
    await audit({ actorId: admin.id, action: "ANNOUNCEMENT_DELETED", targetType: "Announcement", targetId: a.id, metadata: { title: a.title }, ipAddress: clientIp(req) }, tx);
  });
  return ok({ deleted: true });
});
