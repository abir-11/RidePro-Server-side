import { prisma } from "~/config/database";
import { studentOverview, studentProgress } from "~/modules/analytics/analytics.service";
import { listMyApplications } from "~/modules/application/application.service";
import type { SessionUser } from "~/modules/auth/auth.model";
import { ACTIVE_STATUSES } from "~/modules/availability/availability.service";
import { getLocationTree } from "~/modules/location/location.service";
import { getPaymentForStudent, publicPaymentInfo } from "~/modules/payment/payment.service";
import { getApplicationSettings } from "~/modules/settings/settings.service";
import { listBookings } from "~/modules/train/train.service";
import { badRequest } from "~/shared/errors";
import { toNumber } from "~/shared/utils";
import type { Q } from "./view.public";

export const userOverview = (me: SessionUser) => studentOverview(me.id);

export const userProgress = (me: SessionUser) => studentProgress(me.id);

export async function userBookings(me: SessionUser) {
  const r = await listBookings({ userId: me.id, status: { in: ACTIVE_STATUSES } }, "USER", 1, 100, { startAt: "asc" });
  return r.items;
}

const HISTORY = ["COMPLETED", "CANCELLED", "REJECTED"] as const;

export async function userHistory(me: SessionUser, q: Q) {
  const page = Math.max(1, Number(q.page) || 1);
  const status = HISTORY.includes(q.status as never) ? (q.status as (typeof HISTORY)[number]) : undefined;
  return listBookings({ userId: me.id, status: status ?? { in: [...HISTORY] } }, "USER", page, 10);
}

export async function userReviews(me: SessionUser) {
  const [pending, reviews] = await Promise.all([
    prisma.booking.findMany({ where: { userId: me.id, status: "COMPLETED", review: null, trainerId: { not: null } }, select: { id: true, startAt: true, trainer: { select: { user: { select: { name: true } } } }, course: { select: { title: true } } }, orderBy: { startAt: "desc" } }),
    prisma.review.findMany({ where: { userId: me.id }, orderBy: { createdAt: "desc" }, include: { trainer: { select: { slug: true, user: { select: { name: true } } } }, booking: { select: { course: { select: { title: true } } } } } }),
  ]);
  return { pending, reviews };
}

/** Trainers an admin has assigned to this student, with the sessions ahead. */
export async function userTrainers(me: SessionUser) {
  const [r, waiting] = await Promise.all([
    listBookings({ userId: me.id, trainerId: { not: null }, status: { in: ["TRAINER_ASSIGNED", "CONFIRMED", "COMPLETED"] } }, "USER", 1, 50, { startAt: "desc" }),
    prisma.booking.count({ where: { userId: me.id, status: "PENDING" } }),
  ]);
  return { bookings: r.items, waiting };
}

export async function userPayments(me: SessionUser) {
  const [payments, info] = await Promise.all([
    prisma.payment.findMany({
      where: { booking: { userId: me.id } },
      orderBy: { createdAt: "desc" },
      select: { id: true, amount: true, status: true, method: true, reference: true, paidAt: true, createdAt: true, booking: { select: { id: true, code: true, status: true, startAt: true, course: { select: { title: true } } } } },
    }),
    publicPaymentInfo(),
  ]);
  return { payments: payments.map((p) => ({ ...p, amount: toNumber(p.amount) })), open: !!info };
}

export async function userPayment(me: SessionUser, q: Q) {
  if (!q.id) throw badRequest("Missing booking.");
  return getPaymentForStudent(me, q.id);
}

/** Account details for the profile and settings pages (any role). */
export async function account(me: SessionUser) {
  const [u, tree] = await Promise.all([
    prisma.user.findUniqueOrThrow({
      where: { id: me.id },
      select: {
        id: true, name: true, email: true, phone: true, role: true, avatarKey: true, emailVerified: true, googleId: true, passwordHash: true, createdAt: true, lastLoginAt: true,
        profile: { select: { address: true, bio: true, dateOfBirth: true, gender: true, emailNotifications: true, preferredArea: { select: { id: true, districtId: true, district: { select: { divisionId: true } } } } } },
      },
    }),
    getLocationTree(),
  ]);
  const { avatarKey, googleId, passwordHash, ...rest } = u;
  return { user: { ...rest, hasAvatar: !!avatarKey, hasGoogle: !!googleId, hasPassword: !!passwordHash }, tree };
}

/** The user dashboard's application card: the latest application and what is asked for. */
export async function userApplication(me: SessionUser) {
  const [apps, checklist] = await Promise.all([listMyApplications(me.id), getApplicationSettings()]);
  return { apps, checklist };
}
