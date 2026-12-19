import { prisma } from "~/config/database";
import { ACTIVE_STATUSES } from "~/modules/availability/availability.service";
import { cached } from "~/shared/cache";
import { toNumber } from "~/shared/utils";

function monthKeys(n: number) {
  const now = new Date();
  const out: { key: string; start: Date; label: string }[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push({ key: start.toISOString().slice(0, 7), start, label: start.toLocaleString("en-US", { month: "short", timeZone: "UTC" }) });
  }
  return out;
}

// Dashboard summaries stay cached for at most 30 seconds, and any change to a listed model drops them.
// The booking and payment screens themselves always read the database.

export const adminOverview = () => cached("admin-overview", 30, ["User", "TrainerProfile", "TrainerApplication", "Booking", "Payment", "Course", "Bike", "AuditLog"], loadAdminOverview);

async function loadAdminOverview() {
  const months = monthKeys(6);
  const since = months[0]!.start;
  const monthStart = months[months.length - 1]!.start;
  const [paymentsToVerify, users, trainers, verifiedTrainers, pendingApps, bookingsByStatus, revenueAgg, monthRevenueAgg, recentUsers, recentBookings, bookingRows, userRows, paymentRows, recentActivity, bikes, availableBikes, newContacts] =
    await Promise.all([
      prisma.payment.count({ where: { status: "PAYMENT_SUBMITTED" } }),
      prisma.user.count({ where: { role: "USER", deletedAt: null } }),
      prisma.trainerProfile.count({ where: { user: { deletedAt: null } } }),
      prisma.trainerProfile.count({ where: { licenseVerified: true, isSuspended: false, user: { deletedAt: null, status: "ACTIVE" } } }),
      prisma.trainerApplication.count({ where: { status: { in: ["SUBMITTED", "UNDER_REVIEW"] } } }),
      prisma.booking.groupBy({ by: ["status"], _count: true }),
      prisma.payment.aggregate({ where: { status: "VERIFIED" }, _sum: { amount: true, platformFee: true } }),
      prisma.payment.aggregate({ where: { status: "VERIFIED", paidAt: { gte: monthStart } }, _sum: { amount: true } }),
      prisma.user.findMany({ orderBy: { createdAt: "desc" }, take: 5, select: { id: true, name: true, email: true, role: true, createdAt: true } }),
      prisma.booking.findMany({ orderBy: { createdAt: "desc" }, take: 6, include: { user: { select: { name: true } }, trainer: { select: { user: { select: { name: true } } } }, course: { select: { title: true } } } }),
      prisma.booking.findMany({ where: { createdAt: { gte: since } }, select: { createdAt: true, status: true } }),
      prisma.user.findMany({ where: { createdAt: { gte: since } }, select: { createdAt: true, role: true } }),
      prisma.payment.findMany({ where: { status: "VERIFIED", paidAt: { gte: since } }, select: { paidAt: true, amount: true } }),
      prisma.auditLog.findMany({ orderBy: { createdAt: "desc" }, take: 6, include: { actor: { select: { name: true } } } }),
      prisma.bike.count({ where: { deletedAt: null } }),
      prisma.bike.count({ where: { deletedAt: null, status: "AVAILABLE" } }),
      prisma.contactMessage.count({ where: { handledAt: null } }),
    ]);
  const status = Object.fromEntries(bookingsByStatus.map((b) => [b.status, b._count])) as Record<string, number>;
  const totalBookings = Object.values(status).reduce((a, b) => a + b, 0);
  const series = months.map((m) => ({
    month: m.label,
    bookings: bookingRows.filter((b) => b.createdAt.toISOString().startsWith(m.key)).length,
    completed: bookingRows.filter((b) => b.status === "COMPLETED" && b.createdAt.toISOString().startsWith(m.key)).length,
    users: userRows.filter((u) => u.createdAt.toISOString().startsWith(m.key)).length,
    revenue: paymentRows.filter((p) => p.paidAt?.toISOString().startsWith(m.key)).reduce((s, p) => s + toNumber(p.amount), 0),
  }));
  return {
    totals: {
      users,
      trainers,
      verifiedTrainers,
      pendingApps,
      totalBookings,
      bikes,
      availableBikes,
      newContacts,
      confirmedBookings: status.CONFIRMED ?? 0,
      completedBookings: status.COMPLETED ?? 0,
      cancelledBookings: status.CANCELLED ?? 0,
      pendingBookings: status.PENDING ?? 0,
      awaitingConfirmation: status.TRAINER_ASSIGNED ?? 0,
      paymentsToVerify,
      revenue: toNumber(revenueAgg._sum.amount),
      platformFees: toNumber(revenueAgg._sum.platformFee),
      monthRevenue: toNumber(monthRevenueAgg._sum.amount),
    },
    statusBreakdown: ["PENDING", "TRAINER_ASSIGNED", "CONFIRMED", "COMPLETED", "CANCELLED", "REJECTED"].map((s) => ({ status: s, count: status[s] ?? 0 })),
    series,
    recentUsers,
    recentBookings,
    recentActivity,
  };
}

export const trainerOverview = (trainerId: string) => cached(`trainer-overview:${trainerId}`, 30, ["User", "TrainerProfile", "Booking", "Payment", "Course", "Area"], () => loadTrainerOverview(trainerId));

async function loadTrainerOverview(trainerId: string) {
  const now = new Date();
  const months = monthKeys(6);
  const [sessions, statusGroups, upcoming, totalStudents, trainer, payments, bookingRows, upcomingSessions] = await Promise.all([
    prisma.booking.aggregate({ where: { trainerId }, _sum: { sessionsDone: true } }),
    prisma.booking.groupBy({ by: ["status"], where: { trainerId }, _count: true }),
    prisma.booking.findMany({
      where: { trainerId, status: "CONFIRMED", startAt: { gte: now } },
      orderBy: { startAt: "asc" },
      take: 5,
      include: { user: { select: { name: true, phone: true } }, course: { select: { title: true } }, area: { select: { name: true } } },
    }),
    prisma.user.count({ where: { bookings: { some: { trainerId, status: { in: ["CONFIRMED", "COMPLETED"] } } } } }),
    prisma.trainerProfile.findUniqueOrThrow({ where: { id: trainerId }, select: { ratingAvg: true, ratingCount: true } }),
    prisma.payment.findMany({ where: { booking: { trainerId }, status: "VERIFIED", paidAt: { gte: months[0]!.start } }, select: { paidAt: true, trainerAmount: true } }),
    prisma.booking.findMany({ where: { trainerId, createdAt: { gte: months[0]!.start } }, select: { createdAt: true, status: true } }),
    prisma.booking.count({ where: { trainerId, status: "CONFIRMED", startAt: { gte: now } } }),
  ]);
  const s = Object.fromEntries(statusGroups.map((g) => [g.status, g._count])) as Record<string, number>;
  const thisMonth = months[months.length - 1]!.key;
  const series = months.map((m) => ({
    month: m.label,
    bookings: bookingRows.filter((b) => b.createdAt.toISOString().startsWith(m.key)).length,
    earnings: payments.filter((p) => p.paidAt?.toISOString().startsWith(m.key)).reduce((a, p) => a + toNumber(p.trainerAmount), 0),
  }));
  return {
    totals: {
      totalStudents,
      totalBookings: Object.values(s).reduce((a, b) => a + b, 0),
      upcomingSessions,
      completedSessions: sessions._sum.sessionsDone ?? 0,
      awaitingConfirmation: s.TRAINER_ASSIGNED ?? 0,
      monthlyEarnings: payments.filter((p) => p.paidAt?.toISOString().startsWith(thisMonth)).reduce((a, p) => a + toNumber(p.trainerAmount), 0),
      rating: Math.round(trainer.ratingAvg * 10) / 10,
      ratingCount: trainer.ratingCount,
    },
    upcoming,
    series,
  };
}

export const studentOverview = (userId: string) => cached(`student-overview:${userId}`, 30, ["User", "TrainerProfile", "Booking", "Payment", "Review", "Course", "Area"], () => loadStudentOverview(userId));

async function loadStudentOverview(userId: string) {
  const now = new Date();
  const [groups, upcoming, courses, reviewable, unpaid] = await Promise.all([
    prisma.booking.groupBy({ by: ["status"], where: { userId }, _count: true }),
    prisma.booking.findMany({
      where: { userId, status: { in: ACTIVE_STATUSES }, startAt: { gte: now } },
      orderBy: { startAt: "asc" },
      take: 5,
      select: { id: true, code: true, status: true, startAt: true, sessionsDone: true, sessionsTotal: true, trainer: { select: { slug: true, user: { select: { name: true } } } }, course: { select: { title: true } }, area: { select: { name: true } }, bike: { select: { name: true } } },
    }),
    studentProgress(userId),
    prisma.booking.count({ where: { userId, status: "COMPLETED", review: null } }),
    prisma.payment.count({ where: { status: { in: ["UNPAID", "REJECTED"] }, booking: { userId, status: { in: [...ACTIVE_STATUSES, "COMPLETED"] } } } }),
  ]);
  const s = Object.fromEntries(groups.map((g) => [g.status, g._count])) as Record<string, number>;
  return {
    totals: { upcoming: (s.PENDING ?? 0) + (s.TRAINER_ASSIGNED ?? 0) + (s.CONFIRMED ?? 0), completed: courses.reduce((n, c) => n + c.completed, 0), cancelled: s.CANCELLED ?? 0, reviewable, unpaid },
    upcoming,
    progress: courses.map((c) => ({ courseId: c.course.id, title: c.course.title, done: c.completed, total: c.course.totalSessions, percent: c.percent })),
  };
}

/** Per-course learning progress for a student, counted in finished sessions. */
export async function studentProgress(userId: string) {
  const bookings = await prisma.booking.findMany({
    where: { userId, status: { in: [...ACTIVE_STATUSES, "COMPLETED"] } },
    orderBy: { startAt: "asc" },
    select: {
      status: true, startAt: true, sessionsDone: true, trainerFeedback: true, progressScore: true, courseId: true,
      course: { select: { id: true, title: true, totalSessions: true, slug: true } },
      trainer: { select: { user: { select: { name: true } } } },
      sessions: { orderBy: { number: "asc" }, select: { startAt: true, feedback: true, progressScore: true } },
    },
  });
  const now = new Date();
  type Row = { course: { id: string; title: string; totalSessions: number; slug: string }; completed: number; next: Date | null; feedback: { date: Date; trainer: string; text: string; score: number | null }[]; lastScore: number | null };
  const map = new Map<string, Row>();
  for (const b of bookings) {
    const e: Row = map.get(b.courseId) ?? { course: b.course, completed: 0, next: null, feedback: [], lastScore: null };
    const trainer = b.trainer?.user.name ?? "RidePro";
    e.completed += b.sessionsDone;
    // Bookings from before course packages keep their feedback on the booking itself.
    const notes = b.sessions.length ? b.sessions : b.status === "COMPLETED" ? [{ startAt: b.startAt, feedback: b.trainerFeedback, progressScore: b.progressScore }] : [];
    for (const n of notes) {
      if (n.feedback) e.feedback.push({ date: n.startAt, trainer, text: n.feedback, score: n.progressScore });
      if (n.progressScore != null) e.lastScore = n.progressScore;
    }
    if (b.status !== "COMPLETED" && b.startAt >= now && (!e.next || b.startAt < e.next)) e.next = b.startAt;
    map.set(b.courseId, e);
  }
  return [...map.values()].map((e) => ({
    ...e,
    percent: Math.min(100, Math.round((e.completed / e.course.totalSessions) * 100)),
    isComplete: e.completed >= e.course.totalSessions,
  }));
}

/** Aggregates for the admin Reports page over a date range (by session start, Bangladesh time). */
export const adminReports = (from: Date, to: Date) => cached(`admin-reports:${from.getTime()}-${to.getTime()}`, 30, ["User", "TrainerProfile", "Booking", "Payment", "Course", "Area"], () => loadAdminReports(from, to));

async function loadAdminReports(from: Date, to: Date) {
  const where = { startAt: { gte: from, lt: to } };
  const [byStatus, byArea, byCourse, byTrainer, paid, newUsers, newTrainers] = await Promise.all([
    prisma.booking.groupBy({ by: ["status"], where, _count: true }),
    prisma.booking.groupBy({ by: ["areaId"], where, _count: true, orderBy: { _count: { areaId: "desc" } }, take: 8 }),
    prisma.booking.groupBy({ by: ["courseId"], where, _count: true, orderBy: { _count: { courseId: "desc" } }, take: 8 }),
    prisma.booking.groupBy({ by: ["trainerId"], where: { ...where, status: "COMPLETED" }, _count: true, orderBy: { _count: { trainerId: "desc" } }, take: 8 }),
    prisma.payment.aggregate({ where: { status: "VERIFIED", booking: where }, _sum: { amount: true, platformFee: true, trainerAmount: true }, _count: true }),
    prisma.user.count({ where: { role: "USER", createdAt: { gte: from, lt: to } } }),
    prisma.trainerProfile.count({ where: { approvedAt: { gte: from, lt: to } } }),
  ]);
  const [areas, courses, trainers] = await Promise.all([
    prisma.area.findMany({ where: { id: { in: byArea.map((a) => a.areaId) } }, select: { id: true, name: true } }),
    prisma.course.findMany({ where: { id: { in: byCourse.map((c) => c.courseId) } }, select: { id: true, title: true } }),
    prisma.trainerProfile.findMany({ where: { id: { in: byTrainer.flatMap((t) => t.trainerId ?? []) } }, select: { id: true, ratingAvg: true, user: { select: { name: true } } } }),
  ]);
  const s = Object.fromEntries(byStatus.map((b) => [b.status, b._count])) as Record<string, number>;
  const total = Object.values(s).reduce((a, b) => a + b, 0);
  const decided = (s.CONFIRMED ?? 0) + (s.COMPLETED ?? 0) + (s.CANCELLED ?? 0) + (s.REJECTED ?? 0);
  return {
    totals: {
      bookings: total,
      completed: s.COMPLETED ?? 0,
      cancellationRate: total ? Math.round(((s.CANCELLED ?? 0) / total) * 100) : 0,
      acceptanceRate: decided ? Math.round((((s.CONFIRMED ?? 0) + (s.COMPLETED ?? 0) + (s.CANCELLED ?? 0)) / decided) * 100) : 0,
      revenue: toNumber(paid._sum.amount),
      platformFees: toNumber(paid._sum.platformFee),
      trainerPayouts: toNumber(paid._sum.trainerAmount),
      paidCount: paid._count,
      newUsers,
      newTrainers,
    },
    byStatus: ["PENDING", "TRAINER_ASSIGNED", "CONFIRMED", "COMPLETED", "CANCELLED", "REJECTED"].map((k) => ({ status: k.charAt(0) + k.slice(1).toLowerCase().replace("_", " "), count: s[k] ?? 0 })),
    byArea: byArea.map((a) => ({ name: areas.find((x) => x.id === a.areaId)?.name ?? "—", count: a._count })),
    byCourse: byCourse.map((c) => ({ name: courses.find((x) => x.id === c.courseId)?.title ?? "—", count: c._count })),
    topTrainers: byTrainer.map((t) => {
      const tr = trainers.find((x) => x.id === t.trainerId);
      return { name: tr?.user.name ?? "—", completed: t._count, rating: tr?.ratingAvg ?? 0 };
    }),
  };
}
