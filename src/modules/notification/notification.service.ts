import type { NotificationType, Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma, type Tx } from "~/config/database";
import type { SessionUser } from "~/modules/auth/auth.model";
import { audit } from "~/shared/audit";
import { badRequest, notFound } from "~/shared/errors";
import type { announcementSchema } from "./notification.validation";

type NewNotification = { userId: string; type: NotificationType; title: string; body: string; link?: string };

/**
 * Central place where notifications are created. Delivery is database-backed
 * (polled by the client). A future WebSocket push can subscribe here.
 */
export async function notify(n: NewNotification | NewNotification[], db: Tx = prisma) {
  const list = Array.isArray(n) ? n : [n];
  if (list.length === 0) return;
  await db.notification.createMany({ data: list });
}

export async function notifyAdmins(n: Omit<NewNotification, "userId">, db: Tx = prisma) {
  const admins = await db.user.findMany({ where: { role: "ADMIN", status: "ACTIVE", deletedAt: null }, select: { id: true } });
  await notify(admins.map((a) => ({ ...n, userId: a.id })), db);
}

export async function listNotifications(userId: string, opts: { page: number; pageSize: number; unreadOnly?: boolean }) {
  const where = { userId, ...(opts.unreadOnly ? { readAt: null } : {}) };
  const [items, total, unread] = await Promise.all([
    prisma.notification.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (opts.page - 1) * opts.pageSize,
      take: opts.pageSize,
    }),
    prisma.notification.count({ where }),
    prisma.notification.count({ where: { userId, readAt: null } }),
  ]);
  return { items, total, unread };
}

export function unreadCount(userId: string) {
  return prisma.notification.count({ where: { userId, readAt: null } });
}

/** Only ever touches the caller's own notifications (IDOR-safe). */
export async function markRead(userId: string, ids: string[] | "all") {
  const where = ids === "all" ? { userId, readAt: null } : { userId, id: { in: ids }, readAt: null };
  const r = await prisma.notification.updateMany({ where, data: { readAt: new Date() } });
  return r.count;
}

/** Deletes the caller's own notifications: the given ones, or everything already read. */
export async function deleteNotifications(userId: string, ids: string[] | "read") {
  const where = ids === "read" ? { userId, readAt: { not: null } } : { userId, id: { in: ids } };
  return (await prisma.notification.deleteMany({ where })).count;
}

// ───────────────────────── Announcements ─────────────────────────

export const listAnnouncements = () => prisma.announcement.findMany({ orderBy: { createdAt: "desc" }, take: 50, include: { author: { select: { name: true } } } });

export async function sendAnnouncement(admin: SessionUser, input: z.output<typeof announcementSchema>) {
  const audiences: Record<typeof input.audience, Prisma.UserWhereInput> = {
    ALL: { role: { in: ["USER", "TRAINER"] } },
    USERS: { role: "USER" },
    TRAINERS: { role: "TRAINER" },
    SPECIFIC: { email: { in: input.recipientEmails ?? [], mode: "insensitive" } },
  };
  const ids = (await prisma.user.findMany({ where: { status: "ACTIVE", deletedAt: null, ...audiences[input.audience] }, select: { id: true } })).map((r) => r.id);
  if (ids.length === 0) throw badRequest("No matching recipients found.");
  return prisma.$transaction(async (tx) => {
    const a = await tx.announcement.create({ data: { authorId: admin.id, title: input.title, body: input.body, audience: input.audience, recipientIds: input.audience === "SPECIFIC" ? ids : [], recipientCount: ids.length } });
    await notify(ids.map((userId) => ({ userId, type: "ANNOUNCEMENT" as const, title: input.title, body: input.body })), tx);
    await audit({ actorId: admin.id, action: "ANNOUNCEMENT_SENT", targetType: "Announcement", targetId: a.id, metadata: { audience: input.audience, recipients: ids.length } }, tx);
    return a;
  });
}

/** Takes an announcement back: it also disappears from everyone's notifications. */
export async function deleteAnnouncement(admin: SessionUser, id: string, ip: string) {
  const a = await prisma.announcement.findUnique({ where: { id } });
  if (!a) throw notFound("Announcement not found.");
  await prisma.$transaction(async (tx) => {
    // Notifications carry no announcement id. They are written in the same transaction, so the text and the time identify them.
    await tx.notification.deleteMany({ where: { type: "ANNOUNCEMENT", title: a.title, body: a.body, createdAt: { gte: new Date(a.createdAt.getTime() - 60_000), lte: new Date(a.createdAt.getTime() + 60_000) } } });
    await tx.announcement.delete({ where: { id } });
    await audit({ actorId: admin.id, action: "ANNOUNCEMENT_DELETED", targetType: "Announcement", targetId: id, metadata: { title: a.title }, ipAddress: ip }, tx);
  });
}
