import { prisma } from "~/config/database";
import type { SessionUser } from "~/modules/auth/auth.model";
import { audit } from "~/shared/audit";
import { formatDhaka } from "~/shared/time";
import { toNumber } from "~/shared/utils";

/** CSV downloads for administrators. Never contains passwords, tokens, documents or chat messages. */
export const EXPORTS = ["users", "trainers", "applications", "bookings", "payments", "bikes", "contact-messages", "reviews"] as const;

export type ExportName = (typeof EXPORTS)[number];

const LIMIT = 10_000;

type Cell = string | number | boolean | Date | null | undefined;

type Rows = { head: string[]; rows: Cell[][] };

/** Quotes every value, and stops spreadsheets from running text that looks like a formula. */
function cell(v: Cell) {
  let s = v == null ? "" : v instanceof Date ? formatDhaka(v) : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

const newest = { orderBy: { createdAt: "desc" as const }, take: LIMIT };

const loaders: Record<ExportName, () => Promise<Rows>> = {
  users: async () => ({
    head: ["Name", "Email", "Phone", "Role", "Status", "Email verified", "Bookings", "Joined", "Last sign-in", "Deleted"],
    rows: (await prisma.user.findMany({ ...newest, select: { name: true, email: true, phone: true, role: true, status: true, emailVerified: true, createdAt: true, lastLoginAt: true, deletedAt: true, _count: { select: { bookings: true } } } })).map((u) => [u.name, u.email, u.phone, u.role, u.status, !!u.emailVerified, u._count.bookings, u.createdAt, u.lastLoginAt, u.deletedAt]),
  }),
  trainers: async () => ({
    head: ["Name", "Email", "Phone", "Licence number", "Licence category", "Licence verified", "Suspended", "Rating", "Reviews", "Completed sessions", "Areas", "Approved"],
    rows: (await prisma.trainerProfile.findMany({ ...newest, include: { user: { select: { name: true, email: true, phone: true } }, locations: { select: { area: { select: { name: true } } } } } })).map((t) => [t.user.name, t.user.email, t.user.phone, t.licenseNumber, t.licenseCategory, t.licenseVerified, t.isSuspended, Math.round(t.ratingAvg * 10) / 10, t.ratingCount, t.completedSessions, t.locations.map((l) => l.area.name).join("; "), t.approvedAt]),
  }),
  applications: async () => ({
    head: ["Name", "Email", "Phone", "Status", "Riding years", "Teaching years", "Licence category", "Submitted", "Reviewed", "Reason"],
    rows: (await prisma.trainerApplication.findMany({ ...newest, where: { status: { not: "DRAFT" } } })).map((a) => [a.fullName, a.email, a.phone, a.status, a.drivingYears, a.teachingYears, a.licenseCategory, a.submittedAt, a.reviewedAt, a.decisionReason]),
  }),
  bookings: async () => ({
    head: ["Booking ID", "Status", "Student", "Student email", "Phone", "Course", "Bike", "Trainer", "Area", "Session time", "Sessions done", "Sessions total", "Price (BDT)", "Payment", "Requested"],
    rows: (await prisma.booking.findMany({ ...newest, include: { user: { select: { name: true, email: true } }, course: { select: { title: true } }, bike: { select: { name: true } }, trainer: { select: { user: { select: { name: true } } } }, area: { select: { name: true } }, payment: { select: { status: true } } } })).map((b) => [b.code, b.status, b.user.name, b.user.email, b.contactPhone, b.course.title, b.bike?.name, b.trainer?.user.name, b.area.name, b.startAt, b.sessionsDone, b.sessionsTotal, toNumber(b.price), b.payment?.status, b.createdAt]),
  }),
  payments: async () => ({
    head: ["Booking ID", "Student", "Status", "Amount (BDT)", "Platform fee (BDT)", "Trainer share (BDT)", "Method", "Reference", "Paid", "Trainer payout"],
    rows: (await prisma.payment.findMany({ ...newest, include: { booking: { select: { code: true, user: { select: { name: true } } } } } })).map((p) => [p.booking.code, p.booking.user.name, p.status, toNumber(p.amount), toNumber(p.platformFee), toNumber(p.trainerAmount), p.method, p.reference, p.paidAt, p.payoutStatus]),
  }),
  bikes: async () => ({
    head: ["Name", "Brand", "Model", "Year", "Engine", "Category", "Status", "Featured", "Bookings", "Added"],
    rows: (await prisma.bike.findMany({ ...newest, where: { deletedAt: null }, include: { category: { select: { name: true } }, _count: { select: { bookings: true } } } })).map((b) => [b.name, b.brand, b.model, b.year, b.engine, b.category.name, b.status, b.isFeatured, b._count.bookings, b.createdAt]),
  }),
  "contact-messages": async () => ({
    head: ["Name", "Email", "Phone", "Subject", "Message", "Received", "Handled"],
    rows: (await prisma.contactMessage.findMany(newest)).map((m) => [m.name, m.email, m.phone, m.subject, m.message, m.createdAt, m.handledAt]),
  }),
  reviews: async () => ({
    head: ["Student", "Trainer", "Booking ID", "Rating", "Behaviour", "Comment", "Status", "Reported", "Written"],
    rows: (await prisma.review.findMany({ ...newest, include: { user: { select: { name: true } }, trainer: { select: { user: { select: { name: true } } } }, booking: { select: { code: true } } } })).map((r) => [r.user.name, r.trainer.user.name, r.booking.code, r.rating, r.behaviorRating, r.comment, r.status, r.isReported, r.createdAt]),
  }),
};

export async function exportCsv(admin: SessionUser, name: ExportName, ip?: string) {
  const { head, rows } = await loaders[name]();
  await audit({ actorId: admin.id, action: "DATA_EXPORTED", targetType: "Export", targetId: name, metadata: { rows: rows.length }, ipAddress: ip });
  // The byte order mark makes Excel read Bangla names correctly.
  return "\uFEFF" + [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
