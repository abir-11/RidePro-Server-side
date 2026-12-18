import type { NotificationType } from "@prisma/client";
import { prisma, type Tx } from "~/lib/prisma";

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
