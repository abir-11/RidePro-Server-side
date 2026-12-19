import type { BookingStatus, Prisma } from "@prisma/client";
import { prisma, type Tx } from "~/config/database";
import type { SessionUser } from "~/modules/auth/auth.model";
import { notify } from "~/modules/notification/notification.service";
import { audit } from "~/shared/audit";
import { conflict, forbidden, notFound } from "~/shared/errors";

/**
 * One-to-one chat between a student and the trainer assigned to their booking.
 * Only those two people can read it. Administrators need the separate moderation permission,
 * and every time they open a conversation it is written to the audit log.
 */
const OPEN_STATUSES: BookingStatus[] = ["TRAINER_ASSIGNED", "CONFIRMED", "COMPLETED"];

const PAGE = 40;

const convInclude = {
  booking: { select: { id: true, code: true, status: true, startAt: true, trainerId: true, course: { select: { title: true } } } },
  student: { select: { id: true, name: true, avatarKey: true } },
  trainer: { select: { id: true, userId: true, user: { select: { id: true, name: true, avatarKey: true } } } },
} satisfies Prisma.ConversationInclude;

type Loaded = Prisma.ConversationGetPayload<{ include: typeof convInclude }>;

/** The conversations a person takes part in. A trainer loses access when the booking goes to someone else. */
async function mine(me: SessionUser): Promise<Prisma.ConversationWhereInput> {
  if (me.role === "USER") return { studentId: me.id };
  if (me.role === "TRAINER") {
    const t = await prisma.trainerProfile.findUnique({ where: { userId: me.id }, select: { id: true } });
    if (t) return { trainerId: t.id, booking: { trainerId: t.id } };
  }
  throw forbidden();
}

const closedReason = (c: Loaded) =>
  c.closedAt ? "RidePro closed this conversation." : c.booking.trainerId !== c.trainerId ? "This trainer is no longer assigned to your booking." : !OPEN_STATUSES.includes(c.booking.status) ? "This booking is closed, so no new messages can be sent." : null;

function present(c: Loaded, me: SessionUser) {
  const other = me.role === "TRAINER" ? c.student : c.trainer.user;
  return {
    id: c.id,
    other: { id: other.id, name: other.name, hasAvatar: !!other.avatarKey },
    booking: { id: c.booking.id, code: c.booking.code, status: c.booking.status, startAt: c.booking.startAt, course: c.booking.course.title },
    lastMessageAt: c.lastMessageAt,
    closedReason: closedReason(c),
  };
}

/** Called when a trainer is assigned, so both sides find the conversation at once. */
export const ensureConversation = (db: Tx, b: { id: string; userId: string }, trainerId: string) =>
  db.conversation.upsert({ where: { bookingId_trainerId: { bookingId: b.id, trainerId } }, create: { bookingId: b.id, studentId: b.userId, trainerId }, update: {} });

/** Opens the conversation of a booking. Creates it for bookings that are older than the chat. */
export async function openConversation(me: SessionUser, bookingId: string) {
  const b = await prisma.booking.findUnique({ where: { id: bookingId }, select: { id: true, userId: true, status: true, trainerId: true, trainer: { select: { userId: true } } } });
  if (!b || (b.userId !== me.id && b.trainer?.userId !== me.id)) throw notFound("Booking not found.");
  if (!b.trainerId) throw conflict("You can send messages once a trainer is assigned.");
  return { id: (await ensureConversation(prisma, b, b.trainerId)).id };
}

const unreadWhere = (me: SessionUser, conversation: Prisma.ConversationWhereInput): Prisma.MessageWhereInput => ({ readAt: null, removedAt: null, senderId: { not: me.id }, conversation });

export async function unreadMessages(me: SessionUser) {
  if (me.role === "ADMIN") return 0;
  return prisma.message.count({ where: unreadWhere(me, await mine(me)) });
}

export async function listConversations(me: SessionUser) {
  const where = await mine(me);
  const [rows, unread] = await Promise.all([
    prisma.conversation.findMany({ where, include: { ...convInclude, messages: { orderBy: { createdAt: "desc" }, take: 1, select: { body: true, senderId: true, removedAt: true } } }, orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }], take: 100 }),
    prisma.message.groupBy({ by: ["conversationId"], where: unreadWhere(me, where), _count: true }),
  ]);
  const counts = new Map(unread.map((u) => [u.conversationId, u._count]));
  return rows.map(({ messages: [last], ...c }) => ({ ...present(c, me), unread: counts.get(c.id) ?? 0, last: last ? { text: last.removedAt ? "Message removed" : last.body.slice(0, 120), mine: last.senderId === me.id } : null }));
}

async function findMine(me: SessionUser, id: string): Promise<Loaded> {
  const c = await prisma.conversation.findFirst({ where: { AND: [{ id }, await mine(me)] }, include: convInclude });
  if (!c) throw notFound("Conversation not found."); // the same answer for other people's conversations
  return c;
}

async function loadMessages(conversationId: string, before?: string) {
  const cursor = before ? await prisma.message.findFirst({ where: { id: before, conversationId }, select: { createdAt: true } }) : null;
  const rows = await prisma.message.findMany({ where: { conversationId, ...(cursor ? { createdAt: { lt: cursor.createdAt } } : {}) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: PAGE + 1, select: { id: true, senderId: true, body: true, readAt: true, removedAt: true, createdAt: true } });
  return { messages: rows.slice(0, PAGE).reverse(), hasMore: rows.length > PAGE };
}

/** The latest messages, or an older page. Opening the latest page marks the other person's messages as read. */
export async function getConversation(me: SessionUser, id: string, before?: string) {
  const c = await findMine(me, id);
  if (!before) {
    await prisma.message.updateMany({ where: { conversationId: id, senderId: { not: me.id }, readAt: null }, data: { readAt: new Date() } });
    await prisma.notification.updateMany({ where: { userId: me.id, type: "MESSAGE", readAt: null, link: messageLink(me.role, id) }, data: { readAt: new Date() } });
  }
  const { messages, hasMore } = await loadMessages(id, before);
  return {
    conversation: present(c, me),
    messages: messages.map((m) => ({ id: m.id, mine: m.senderId === me.id, body: m.removedAt ? "" : m.body, removed: !!m.removedAt, readAt: m.readAt, createdAt: m.createdAt })),
    hasMore,
  };
}

const messageLink = (role: SessionUser["role"], id: string) => `/dashboard/${role === "TRAINER" ? "trainer" : "user"}/messages?c=${id}`;

export async function sendMessage(me: SessionUser, id: string, body: string) {
  const c = await findMine(me, id);
  const reason = closedReason(c);
  if (reason) throw conflict(reason);
  const toTrainer = me.role === "USER";
  const recipientId = toTrainer ? c.trainer.userId : c.studentId;
  const link = messageLink(toTrainer ? "TRAINER" : "USER", id);
  const m = await prisma.$transaction(async (tx) => {
    const now = new Date();
    const m = await tx.message.create({ data: { conversationId: id, senderId: me.id, body, createdAt: now } });
    await tx.conversation.update({ where: { id }, data: { lastMessageAt: now } });
    // One unread notification per conversation is enough, however many messages follow.
    const waiting = await tx.notification.count({ where: { userId: recipientId, type: "MESSAGE", readAt: null, link } });
    if (!waiting) await notify({ userId: recipientId, type: "MESSAGE", title: `New message from ${me.name}`, body: `About ${c.booking.course.title}, booking ${c.booking.code}.`, link }, tx);
    return m;
  });
  return { id: m.id, mine: true, body: m.body, removed: false, readAt: null, createdAt: m.createdAt };
}

// ───────────────────────── Moderation ─────────────────────────

async function requireModerator(admin: SessionUser) {
  if (admin.role !== "ADMIN") throw forbidden();
  const u = await prisma.user.findUniqueOrThrow({ where: { id: admin.id }, select: { canModerateMessages: true } });
  if (!u.canModerateMessages) throw forbidden("You need the message moderation permission to open conversations.");
}

/** Who talks to whom, without any message text. Every administrator may see this. */
export async function adminListConversations(admin: SessionUser, f: { q?: string; page: number; pageSize: number }) {
  if (admin.role !== "ADMIN") throw forbidden();
  const like = { contains: f.q, mode: "insensitive" as const };
  const where: Prisma.ConversationWhereInput = f.q ? { OR: [{ booking: { code: like } }, { student: { name: like } }, { trainer: { user: { name: like } } }] } : {};
  const [rows, total, u] = await Promise.all([
    prisma.conversation.findMany({ where, include: { ...convInclude, _count: { select: { messages: true } } }, orderBy: [{ lastMessageAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }], skip: (f.page - 1) * f.pageSize, take: f.pageSize }),
    prisma.conversation.count({ where }),
    prisma.user.findUniqueOrThrow({ where: { id: admin.id }, select: { canModerateMessages: true } }),
  ]);
  return {
    items: rows.map((c) => ({ id: c.id, student: c.student.name, trainer: c.trainer.user.name, booking: { id: c.booking.id, code: c.booking.code, status: c.booking.status, course: c.booking.course.title }, messages: c._count.messages, lastMessageAt: c.lastMessageAt, closed: !!c.closedAt })),
    total, page: f.page, pageSize: f.pageSize, canModerate: u.canModerateMessages,
  };
}

export async function adminReadConversation(admin: SessionUser, id: string, ip?: string, before?: string) {
  await requireModerator(admin);
  const c = await prisma.conversation.findUnique({ where: { id }, include: convInclude });
  if (!c) throw notFound("Conversation not found.");
  if (!before) await audit({ actorId: admin.id, action: "CONVERSATION_VIEWED", targetType: "Conversation", targetId: id, metadata: { booking: c.booking.code }, ipAddress: ip });
  const { messages, hasMore } = await loadMessages(id, before);
  return {
    id, closed: !!c.closedAt, student: c.student.name, trainer: c.trainer.user.name, booking: { id: c.booking.id, code: c.booking.code, status: c.booking.status, course: c.booking.course.title },
    messages: messages.map((m) => ({ id: m.id, from: m.senderId === c.studentId ? ("student" as const) : ("trainer" as const), body: m.body, removed: !!m.removedAt, createdAt: m.createdAt })),
    hasMore,
  };
}

export async function setConversationClosed(admin: SessionUser, id: string, closed: boolean) {
  await requireModerator(admin);
  const r = await prisma.conversation.updateMany({ where: { id }, data: { closedAt: closed ? new Date() : null } });
  if (!r.count) throw notFound("Conversation not found.");
  await audit({ actorId: admin.id, action: closed ? "CONVERSATION_CLOSED" : "CONVERSATION_REOPENED", targetType: "Conversation", targetId: id });
}

export async function removeMessage(admin: SessionUser, messageId: string) {
  await requireModerator(admin);
  const r = await prisma.message.updateMany({ where: { id: messageId, removedAt: null }, data: { removedAt: new Date() } });
  if (!r.count) throw notFound("Message not found.");
  await audit({ actorId: admin.id, action: "CHAT_MESSAGE_REMOVED", targetType: "Message", targetId: messageId });
}
