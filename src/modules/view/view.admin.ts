import type { ApplicationStatus, DocumentStatus, MessageChannel, MessageStatus, PaymentStatus, PayoutStatus, Prisma, ReviewStatus } from "@prisma/client";
import { prisma } from "~/config/database";
import { env } from "~/config/env";
import { getTrainerForEdit } from "~/modules/admin/admin.service";
import { adminOverview, adminReports } from "~/modules/analytics/analytics.service";
import { adminGetApplication } from "~/modules/application/application.service";
import type { SessionUser } from "~/modules/auth/auth.model";
import { adminListBikes } from "~/modules/bike/bike.service";
import { adminListConversations } from "~/modules/chat/chat.service";
import { courseImageUrl } from "~/modules/course/course.service";
import { getLocationTree } from "~/modules/location/location.service";
import { smsConfigured, smsGateway, whatsappConfigured } from "~/modules/messaging/messaging.providers";
import { whatsappDeepLink } from "~/modules/messaging/messaging.service";
import { DOCUMENT_TYPES, getApplicationSettings, getMessagingSettings, getPaymentSettings, getSettings } from "~/modules/settings/settings.service";
import { getContent } from "~/modules/site/site.service";
import { adminBookingWhere, getAssignmentView, listBookings } from "~/modules/train/train.service";
import { adminBookingQuery } from "~/modules/train/train.validation";
import { safeUserSelect } from "~/modules/user/user.service";
import { cached } from "~/shared/cache";
import { addDays, dhakaToUtc, isDateString, todayInDhaka } from "~/shared/time";
import { toNumber } from "~/shared/utils";
import type { Q } from "./view.public";

const pageOf = (q: Q) => Math.max(1, Number(q.page) || 1);

const search = (q: Q) => q.q?.trim().slice(0, 80) || undefined;

const withAvatar = <T extends { avatarKey: string | null }>({ avatarKey, ...u }: T) => ({ ...u, hasAvatar: !!avatarKey });

export const adminHome = () => adminOverview();

export async function adminUsers(_me: SessionUser, q: Q) {
  const PAGE = 20, page = pageOf(q);
  const where: Prisma.UserWhereInput = { deletedAt: q.status === "DELETED" ? { not: null } : null };
  const s = search(q);
  if (s) where.OR = [{ name: { contains: s, mode: "insensitive" } }, { email: { contains: s, mode: "insensitive" } }, { phone: { contains: s } }];
  if (q.role === "USER" || q.role === "TRAINER" || q.role === "ADMIN") where.role = q.role;
  if (q.status === "ACTIVE" || q.status === "SUSPENDED") where.status = q.status;
  const [users, total] = await Promise.all([
    prisma.user.findMany({ where, select: { ...safeUserSelect, lastLoginAt: true, deletedAt: true, canModerateMessages: true, googleId: true, _count: { select: { bookings: true } }, trainerProfile: { select: { slug: true } } }, orderBy: { createdAt: "desc" }, skip: (page - 1) * PAGE, take: PAGE }),
    prisma.user.count({ where }),
  ]);
  return { items: users.map(({ googleId, ...u }) => ({ ...withAvatar(u), hasGoogle: !!googleId })), total, page, pageSize: PAGE };
}

export async function adminTrainers(_me: SessionUser, q: Q) {
  const PAGE = 20, page = pageOf(q);
  const where: Prisma.TrainerProfileWhereInput = { user: { deletedAt: q.status === "deleted" ? { not: null } : null } };
  const s = search(q);
  if (s) where.OR = [{ user: { name: { contains: s, mode: "insensitive" } } }, { user: { email: { contains: s, mode: "insensitive" } } }, { licenseNumber: { contains: s, mode: "insensitive" } }];
  if (q.status === "active") where.isSuspended = false;
  if (q.status === "suspended") where.isSuspended = true;
  if (q.status === "unverified") where.licenseVerified = false;
  const [trainers, total] = await Promise.all([
    prisma.trainerProfile.findMany({
      where,
      select: {
        id: true, slug: true, licenseNumber: true, licenseCategory: true, licenseVerified: true, ratingAvg: true, ratingCount: true, completedSessions: true, isSuspended: true, isAcceptingBookings: true,
        user: { select: { id: true, name: true, email: true, phone: true, avatarKey: true, deletedAt: true } }, locations: { select: { area: { select: { name: true } } } }, _count: { select: { bookings: true, reviews: true } },
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE,
      take: PAGE,
    }),
    prisma.trainerProfile.count({ where }),
  ]);
  return { items: trainers.map((t) => ({ ...t, user: withAvatar(t.user) })), total, page, pageSize: PAGE };
}

const APP_STATUSES = ["SUBMITTED", "UNDER_REVIEW", "RESUBMISSION_REQUIRED", "APPROVED", "REJECTED", "DRAFT"] as const;

export async function adminApplications(_me: SessionUser, q: Q) {
  const PAGE = 20, page = pageOf(q);
  const status = APP_STATUSES.includes(q.status as never) ? (q.status as ApplicationStatus) : undefined;
  const where: Prisma.TrainerApplicationWhereInput = status ? { status } : { status: { not: "DRAFT" } };
  const s = search(q);
  if (s) where.OR = [{ fullName: { contains: s, mode: "insensitive" } }, { email: { contains: s, mode: "insensitive" } }, { licenseNumber: { contains: s, mode: "insensitive" } }];
  const [apps, total, counts] = await Promise.all([
    prisma.trainerApplication.findMany({
      where,
      select: { id: true, fullName: true, email: true, phone: true, status: true, submittedAt: true, createdAt: true, drivingYears: true, teachingYears: true, licenseCategory: true, documents: { where: { deletedAt: null }, select: { status: true } } },
      orderBy: [{ submittedAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
      skip: (page - 1) * PAGE,
      take: PAGE,
    }),
    prisma.trainerApplication.count({ where }),
    prisma.trainerApplication.groupBy({ by: ["status"], _count: true }),
  ]);
  return { items: apps, total, page, pageSize: PAGE, counts: Object.fromEntries(counts.map((x) => [x.status, x._count])) as Record<string, number> };
}

export async function adminApplication(_me: SessionUser, q: Q) {
  const [app, checklist] = await Promise.all([adminGetApplication(q.id ?? ""), getApplicationSettings()]);
  return { ...app, checklist };
}

export async function adminDocuments(_me: SessionUser, q: Q) {
  const PAGE = 18, page = pageOf(q);
  const status = (["PENDING", "VERIFIED", "REJECTED"] as const).includes(q.status as never) ? (q.status as DocumentStatus) : q.status === "ALL" ? undefined : "PENDING";
  const where: Prisma.TrainerDocumentWhereInput = { deletedAt: null, application: { status: { not: "DRAFT" } }, ...(status ? { status } : {}) };
  if (q.type && (DOCUMENT_TYPES as readonly string[]).includes(q.type)) where.type = q.type as never;
  const [docs, total] = await Promise.all([
    prisma.trainerDocument.findMany({
      where,
      select: { id: true, type: true, originalName: true, mimeType: true, sizeBytes: true, status: true, reviewNote: true, createdAt: true, verifiedBy: { select: { name: true } }, application: { select: { id: true, fullName: true, status: true } } },
      orderBy: { createdAt: "asc" },
      skip: (page - 1) * PAGE,
      take: PAGE,
    }),
    prisma.trainerDocument.count({ where }),
  ]);
  return { items: docs, total, page, pageSize: PAGE };
}

export async function adminBookings(_me: SessionUser, q: Q) {
  const PAGE = 15;
  const parsed = adminBookingQuery.safeParse({ ...Object.fromEntries(Object.entries(q).filter(([, v]) => v)), pageSize: PAGE });
  const f = parsed.success ? parsed.data : adminBookingQuery.parse({ pageSize: PAGE });
  const [counts, r, trainers, areas, courses] = await Promise.all([
    prisma.booking.groupBy({ by: ["status"], _count: true }),
    listBookings(adminBookingWhere(f), "ADMIN", f.page, PAGE),
    prisma.trainerProfile.findMany({ select: { id: true, user: { select: { name: true } } }, orderBy: { user: { name: "asc" } } }),
    prisma.area.findMany({ where: { trainerLocations: { some: {} } }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.course.findMany({ where: { deletedAt: null }, select: { id: true, title: true }, orderBy: { title: "asc" } }),
  ]);
  return { ...r, counts: Object.fromEntries(counts.map((c) => [c.status, c._count])) as Record<string, number>, trainers: trainers.map((t) => ({ id: t.id, name: t.user.name })), areas, courses };
}

/** One booking: request, assignable trainers, payment, messages and history. */
export async function adminBooking(_me: SessionUser, q: Q) {
  const v = await getAssignmentView(q.id ?? "");
  return { ...v, messages: v.messages.map(withManualLink) };
}

/** Requests that still need a trainer or a confirmation, soonest first. */
export async function adminAssignQueue() {
  const [waiting, assigned, recent] = await Promise.all([
    listBookings({ status: "PENDING" }, "ADMIN", 1, 100, { startAt: "asc" }),
    listBookings({ status: "TRAINER_ASSIGNED" }, "ADMIN", 1, 100, { startAt: "asc" }),
    prisma.bookingAssignment.findMany({ orderBy: { createdAt: "desc" }, take: 15, include: { trainer: { select: { user: { select: { name: true } } } }, assignedBy: { select: { name: true } }, booking: { select: { id: true, code: true, course: { select: { title: true } } } } } }),
  ]);
  return { waiting: waiting.items, assigned: assigned.items, recent };
}

export async function adminCourses() {
  const [courses, categories] = await Promise.all([
    prisma.course.findMany({ where: { deletedAt: null }, include: { category: { select: { name: true, vehicleType: true } }, _count: { select: { trainerCourses: { where: { isActive: true } }, bookings: true } } }, orderBy: [{ status: "asc" }, { isFeatured: "desc" }, { sortOrder: "asc" }, { title: "asc" }] }),
    prisma.courseCategory.findMany({ select: { id: true, name: true }, orderBy: { sortOrder: "asc" } }),
  ]);
  return { courses: courses.map(({ imageKey, minPricePerSession: _min, maxPricePerSession: _max, ...c }) => ({ ...c, price: toNumber(c.price), imageUrl: courseImageUrl({ id: c.id, imageKey, updatedAt: c.updatedAt }) })), categories };
}

export const adminCategories = () => prisma.courseCategory.findMany({ orderBy: { sortOrder: "asc" }, include: { _count: { select: { courses: { where: { deletedAt: null } }, bikes: { where: { deletedAt: null } } } } } });

export async function adminLocations() {
  const divisions = await prisma.division.findMany({
    orderBy: { name: "asc" },
    include: { districts: { orderBy: { name: "asc" }, include: { areas: { orderBy: { name: "asc" }, include: { _count: { select: { trainerLocations: true } } } } } } },
  });
  return divisions.map((d) => ({ id: d.id, name: d.name, isActive: d.isActive, districts: d.districts.map((x) => ({ id: x.id, name: x.name, isActive: x.isActive, areas: x.areas.map((a) => ({ id: a.id, name: a.name, isActive: a.isActive, trainers: a._count.trainerLocations })) })) }));
}

export async function adminReviews(_me: SessionUser, q: Q) {
  const PAGE = 12, page = pageOf(q);
  const where: Prisma.ReviewWhereInput = {};
  if (["VISIBLE", "HIDDEN", "REMOVED"].includes(q.status ?? "")) where.status = q.status as ReviewStatus;
  if (q.reported === "1") where.isReported = true;
  const [reviews, total, reportedOpen] = await Promise.all([
    prisma.review.findMany({ where, include: { user: { select: { name: true } }, trainer: { select: { slug: true, user: { select: { name: true } } } }, booking: { select: { code: true, course: { select: { title: true } } } } }, orderBy: [{ isReported: "desc" }, { createdAt: "desc" }], skip: (page - 1) * PAGE, take: PAGE }),
    prisma.review.count({ where }),
    prisma.review.count({ where: { isReported: true, status: "VISIBLE" } }),
  ]);
  return { items: reviews, total, page, pageSize: PAGE, reportedOpen };
}

export async function adminPayments(_me: SessionUser, q: Q) {
  const PAGE = 20, page = pageOf(q);
  const where: Prisma.PaymentWhereInput = {};
  if (["UNPAID", "PAYMENT_SUBMITTED", "VERIFIED", "REJECTED", "REFUNDED"].includes(q.status ?? "")) where.status = q.status as PaymentStatus;
  if (["PENDING", "PAID"].includes(q.payout ?? "")) where.payoutStatus = q.payout as PayoutStatus;
  const s = search(q);
  if (s) where.OR = [{ booking: { code: { contains: s, mode: "insensitive" } } }, { booking: { user: { name: { contains: s, mode: "insensitive" } } } }, { submissions: { some: { transactionId: { contains: s, mode: "insensitive" } } } }];
  const [payments, total, sums] = await Promise.all([
    prisma.payment.findMany({ where, include: { submissions: { orderBy: { createdAt: "desc" }, take: 5, include: { reviewedBy: { select: { name: true } } } }, booking: { select: { id: true, code: true, status: true, startAt: true, user: { select: { name: true } }, trainer: { select: { user: { select: { name: true } } } } } }, recordedBy: { select: { name: true } } }, orderBy: { createdAt: "desc" }, skip: (page - 1) * PAGE, take: PAGE }),
    prisma.payment.count({ where }),
    prisma.payment.groupBy({ by: ["status", "payoutStatus"], _sum: { amount: true, platformFee: true, trainerAmount: true } }),
  ]);
  const sum = (f: (s: (typeof sums)[number]) => boolean, k: "amount" | "platformFee" | "trainerAmount") => sums.filter(f).reduce((a, s) => a + toNumber(s._sum[k]), 0);
  return {
    items: payments.map((p) => ({ ...p, submissions: p.submissions.map((x) => ({ ...x, amount: toNumber(x.amount) })), amount: toNumber(p.amount), platformFee: toNumber(p.platformFee), trainerAmount: toNumber(p.trainerAmount) })),
    total, page, pageSize: PAGE,
    totals: {
      received: sum((s) => s.status === "VERIFIED", "amount"),
      fees: sum((s) => s.status === "VERIFIED", "platformFee"),
      owed: sum((s) => s.status === "VERIFIED" && s.payoutStatus === "PENDING", "trainerAmount"),
      awaiting: sum((s) => ["UNPAID", "PAYMENT_SUBMITTED", "REJECTED"].includes(s.status), "amount"),
    },
  };
}

export async function adminPaymentSettings() {
  const [{ qrKey, ...s }, pending] = await Promise.all([getPaymentSettings(), prisma.payment.count({ where: { status: "PAYMENT_SUBMITTED" } })]);
  return { settings: s, hasQr: !!qrKey, pending };
}

/** Adds a click-to-send link where the admin has to send the message themselves. */
function withManualLink<T extends { channel: string; status: string; toPhone: string; body: string }>(m: T) {
  return { ...m, manualLink: m.channel === "WHATSAPP" && ["NOT_CONFIGURED", "FAILED"].includes(m.status) ? whatsappDeepLink(m.toPhone, m.body) : null };
}

const MESSAGE_STATUSES = ["NOT_CONFIGURED", "QUEUED", "SENT", "DELIVERED", "READ", "FAILED", "SENT_MANUALLY"] as const;

async function messagingView(channel: MessageChannel, q: Q) {
  const PAGE = 20, page = pageOf(q);
  const where: Prisma.MessageDeliveryWhereInput = { channel };
  if (MESSAGE_STATUSES.includes(q.status as never)) where.status = q.status as MessageStatus;
  const [settings, items, total, counts] = await Promise.all([
    getMessagingSettings(),
    prisma.messageDelivery.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * PAGE, take: PAGE, include: { booking: { select: { id: true, code: true, user: { select: { name: true } } } } } }),
    prisma.messageDelivery.count({ where }),
    prisma.messageDelivery.groupBy({ by: ["status"], where: { channel }, _count: true }),
  ]);
  return { settings, items: items.map(withManualLink), total, page, pageSize: PAGE, counts: Object.fromEntries(counts.map((c) => [c.status, c._count])) as Record<string, number> };
}

/** Connection state only. Credentials are never sent to the browser. */
export async function adminWhatsapp(_me: SessionUser, q: Q) {
  const w = env.whatsapp;
  return { ...(await messagingView("WHATSAPP", q)), connection: { sending: whatsappConfigured(), receipts: !!(w.appSecret && w.verifyToken), webhookPath: "/api/webhooks/whatsapp", templatePrefix: w.templatePrefix, language: w.templateLanguage } };
}

export async function adminSms(_me: SessionUser, q: Q) {
  return { ...(await messagingView("SMS", q)), connection: { sending: smsConfigured(), gateway: smsGateway()?.label ?? null } };
}

export async function adminNotifications() {
  const announcements = await prisma.announcement.findMany({ orderBy: { createdAt: "desc" }, take: 30, select: { id: true, title: true, body: true, audience: true, recipientCount: true, createdAt: true, author: { select: { name: true } } } });
  return { announcements };
}

export async function adminBikes(_me: SessionUser, q: Q) {
  const status = (["AVAILABLE", "MAINTENANCE", "ARCHIVED"] as const).find((s) => s === q.status);
  const [r, categories] = await Promise.all([
    adminListBikes({ q: search(q), status, categoryId: q.category || undefined, deleted: q.status === "DELETED", page: pageOf(q), pageSize: 20 }),
    prisma.courseCategory.findMany({ select: { id: true, name: true, status: true }, orderBy: { sortOrder: "asc" } }),
  ]);
  return { ...r, categories };
}

/** Form data for adding (no id) or editing a trainer. */
export async function adminTrainer(_me: SessionUser, q: Q) {
  const [trainer, tree, courses] = await Promise.all([q.id ? getTrainerForEdit(q.id) : null, getLocationTree(), prisma.course.findMany({ where: { deletedAt: null, status: "ACTIVE" }, select: { id: true, title: true, category: { select: { name: true } } }, orderBy: { title: "asc" } })]);
  return { trainer, areas: tree.flatMap((d) => d.districts.flatMap((x) => x.areas.map((a) => ({ id: a.id, name: a.name, district: x.name })))), courses: courses.map((c) => ({ id: c.id, title: c.title, category: c.category.name })) };
}

export async function adminContactMessages(_me: SessionUser, q: Q) {
  const PAGE = 20, page = pageOf(q);
  const where: Prisma.ContactMessageWhereInput = q.status === "handled" ? { handledAt: { not: null } } : q.status === "all" ? {} : { handledAt: null };
  const s = search(q);
  if (s) where.OR = (["name", "email", "subject", "message"] as const).map((k) => ({ [k]: { contains: s, mode: "insensitive" } }));
  const [items, total, open] = await Promise.all([prisma.contactMessage.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * PAGE, take: PAGE }), prisma.contactMessage.count({ where }), prisma.contactMessage.count({ where: { handledAt: null } })]);
  return { items, total, page, pageSize: PAGE, open };
}

export const adminConversations = (me: SessionUser, q: Q) => adminListConversations(me, { q: search(q), page: pageOf(q), pageSize: 20 });

/** The email log. Addresses and results only, never the content. */
export async function adminEmails(_me: SessionUser, q: Q) {
  const PAGE = 25, page = pageOf(q);
  const where: Prisma.EmailDeliveryWhereInput = {};
  const status = (["PENDING", "SENDING", "SENT", "SKIPPED", "FAILED"] as const).find((s) => s === q.status);
  if (status) where.status = status;
  const s = search(q);
  if (s) where.OR = [{ toEmail: { contains: s, mode: "insensitive" } }, { subject: { contains: s, mode: "insensitive" } }];
  const [items, total, counts] = await Promise.all([
    prisma.emailDelivery.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * PAGE, take: PAGE, select: { id: true, event: true, toEmail: true, subject: true, status: true, attempts: true, lastError: true, sentAt: true, createdAt: true } }),
    prisma.emailDelivery.count({ where }),
    prisma.emailDelivery.groupBy({ by: ["status"], _count: true }),
  ]);
  return { items, total, page, pageSize: PAGE, counts: Object.fromEntries(counts.map((c) => [c.status, c._count])) as Record<string, number>, ready: env.emailConfigured };
}

export async function adminContent() {
  const [content, checklist] = await Promise.all([getContent(), getApplicationSettings()]);
  return { content, checklist };
}

export async function adminReportsView(_me: SessionUser, q: Q) {
  const today = todayInDhaka();
  const from = q.from && isDateString(q.from) ? q.from : addDays(today, -90);
  const to = q.to && isDateString(q.to) && q.to >= from ? q.to : addDays(today, 30);
  return { from, to, ...(await adminReports(dhakaToUtc(from, 0), dhakaToUtc(to, 1440))) };
}

export async function adminSettings(me: SessionUser) {
  const [settings, profile] = await Promise.all([getSettings(), prisma.userProfile.findUnique({ where: { userId: me.id }, select: { emailNotifications: true } })]);
  return { settings, emailNotifications: profile?.emailNotifications ?? true };
}

export async function adminAuditLogs(_me: SessionUser, q: Q) {
  const PAGE = 30, page = pageOf(q);
  // Grouped in the database: "distinct" would load the whole log into memory.
  const { actions, targets } = await cached("audit-filters", 60, ["AuditLog"], async () => {
    const [actions, targets] = await Promise.all([prisma.auditLog.groupBy({ by: ["action"], orderBy: { action: "asc" } }), prisma.auditLog.groupBy({ by: ["targetType"], orderBy: { targetType: "asc" } })]);
    return { actions: actions.map((a) => a.action), targets: targets.map((t) => t.targetType) };
  });
  const where: Prisma.AuditLogWhereInput = {};
  if (q.action && actions.includes(q.action)) where.action = q.action;
  if (q.target) where.targetType = { equals: q.target, mode: "insensitive" };
  const from = q.from && isDateString(q.from) ? q.from : undefined;
  const to = q.to && isDateString(q.to) ? q.to : undefined;
  if (from || to) where.createdAt = { ...(from ? { gte: dhakaToUtc(from, 0) } : {}), ...(to ? { lt: dhakaToUtc(to, 1440) } : {}) };
  const s = search(q);
  if (s) where.OR = [{ actor: { name: { contains: s, mode: "insensitive" } } }, { actor: { email: { contains: s, mode: "insensitive" } } }, { targetId: s }];
  const [logs, total] = await Promise.all([
    prisma.auditLog.findMany({ where, include: { actor: { select: { name: true, email: true } } }, orderBy: { createdAt: "desc" }, skip: (page - 1) * PAGE, take: PAGE }),
    prisma.auditLog.count({ where }),
  ]);
  return { items: logs, total, page, pageSize: PAGE, actions, targets };
}
