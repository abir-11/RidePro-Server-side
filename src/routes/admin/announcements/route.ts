import { created, handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { badRequest } from "~/lib/errors";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";
import { announcementSchema } from "~/lib/validations/misc";
import { notify } from "~/services/notifications";

export const GET = handler(async () => {
  await requireUser(["ADMIN"]);
  return ok(await prisma.announcement.findMany({ orderBy: { createdAt: "desc" }, take: 50, include: { author: { select: { name: true } } } }));
});

export const POST = handler(async (req) => {
  const admin = await requireUser(["ADMIN"]);
  const input = await parseJson(req, announcementSchema);
  const base = { status: "ACTIVE" as const, deletedAt: null };
  const recipients =
    input.audience === "ALL" ? await prisma.user.findMany({ where: { ...base, role: { in: ["USER", "TRAINER"] } }, select: { id: true } })
    : input.audience === "USERS" ? await prisma.user.findMany({ where: { ...base, role: "USER" }, select: { id: true } })
    : input.audience === "TRAINERS" ? await prisma.user.findMany({ where: { ...base, role: "TRAINER" }, select: { id: true } })
    : await prisma.user.findMany({ where: { ...base, email: { in: input.recipientEmails ?? [], mode: "insensitive" } }, select: { id: true } });
  if (recipients.length === 0) throw badRequest("No matching recipients found.");
  const ids = recipients.map((r) => r.id);
  const a = await prisma.$transaction(async (tx) => {
    const a = await tx.announcement.create({ data: { authorId: admin.id, title: input.title, body: input.body, audience: input.audience, recipientIds: input.audience === "SPECIFIC" ? ids : [], recipientCount: ids.length } });
    await notify(ids.map((userId) => ({ userId, type: "ANNOUNCEMENT" as const, title: input.title, body: input.body })), tx);
    await audit({ actorId: admin.id, action: "ANNOUNCEMENT_SENT", targetType: "Announcement", targetId: a.id, metadata: { audience: input.audience, recipients: ids.length } }, tx);
    return a;
  });
  return created(a);
});
