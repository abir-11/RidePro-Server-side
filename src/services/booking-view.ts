import type { Prisma } from "@prisma/client";
import type { SessionUser } from "~/lib/session";
import { toNumber } from "~/lib/utils";

export const bookingInclude = {
  user: { select: { id: true, name: true, email: true, phone: true } },
  trainer: { select: { id: true, slug: true, userId: true, ratingAvg: true, ratingCount: true, teachingYears: true, user: { select: { name: true, phone: true, avatarKey: true } } } },
  course: { select: { id: true, title: true, slug: true, totalSessions: true, sessionMinutes: true } },
  area: { select: { id: true, name: true, district: { select: { name: true } } } },
  review: { select: { id: true, rating: true } },
  payment: { select: { id: true, status: true, amount: true } },
  sessions: { select: { id: true, number: true, startAt: true, feedback: true, progressScore: true }, orderBy: { number: "asc" } },
} satisfies Prisma.BookingInclude;

export type LoadedBooking = Prisma.BookingGetPayload<{ include: typeof bookingInclude }>;

/** What each role may see. Trainer phone numbers reach the student only once the booking is confirmed. */
export function presentBooking(b: LoadedBooking, role: SessionUser["role"]) {
  const showPhone = role !== "USER" || b.status === "CONFIRMED" || b.status === "COMPLETED";
  return {
    ...b,
    price: toNumber(b.price),
    payment: b.payment && { ...b.payment, amount: toNumber(b.payment.amount) },
    trainer: b.trainer && {
      id: b.trainer.id,
      slug: b.trainer.slug,
      userId: b.trainer.userId,
      rating: Math.round(b.trainer.ratingAvg * 10) / 10,
      ratingCount: b.trainer.ratingCount,
      teachingYears: b.trainer.teachingYears,
      hasAvatar: !!b.trainer.user.avatarKey,
      user: { name: b.trainer.user.name, phone: showPhone ? b.trainer.user.phone : null },
    },
  };
}
export type BookingView = ReturnType<typeof presentBooking>;
