import { prisma } from "~/lib/prisma";
import { conflict, forbidden, notFound } from "~/lib/errors";
import type { SessionUser } from "~/lib/session";
import { audit } from "~/lib/audit";
import { notify, notifyAdmins } from "./notifications";
import { recalcTrainerRating } from "./trainers";

/** Only the student of a COMPLETED booking may review it, once. */
export async function createReview(user: SessionUser, input: { bookingId: string; rating: number; behaviorRating: number; comment: string }) {
  if (user.role !== "USER") throw forbidden("Only students can write reviews.");
  const booking = await prisma.booking.findUnique({ where: { id: input.bookingId }, include: { review: true, trainer: { select: { id: true, userId: true } }, course: { select: { title: true } } } });
  if (!booking || booking.userId !== user.id) throw notFound("Booking not found.");
  if (booking.status !== "COMPLETED") throw conflict("You can review a trainer after the session is completed.");
  if (!booking.trainer) throw conflict("This booking has no trainer to review.");
  if (booking.review) throw conflict("You have already reviewed this session.");

  const review = await prisma.review.create({
    data: { bookingId: booking.id, userId: user.id, trainerId: booking.trainer.id, rating: input.rating, behaviorRating: input.behaviorRating, comment: input.comment },
  });
  await recalcTrainerRating(booking.trainer.id);
  await notify({ userId: booking.trainer.userId, type: "REVIEW_RECEIVED", title: `New ${input.rating}★ review`, body: `${user.name} reviewed your ${booking.course.title} session.`, link: "/dashboard/trainer/reviews" });
  return review;
}

/** A trainer can report a review on their own profile for moderation. */
export async function reportReview(user: SessionUser, reviewId: string, reason: string) {
  const r = await prisma.review.findUnique({ where: { id: reviewId }, include: { trainer: { select: { userId: true } } } });
  if (!r || r.status === "REMOVED") throw notFound("Review not found.");
  if (user.role !== "TRAINER" || r.trainer.userId !== user.id) throw forbidden();
  await prisma.review.update({ where: { id: r.id }, data: { isReported: true, reportReason: reason, reportedAt: new Date() } });
  await notifyAdmins({ type: "REVIEW_REPORTED", title: "Review reported", body: `A trainer reported a review: ${reason}`, link: "/dashboard/admin/reviews?reported=1" });
}

export async function moderateReview(admin: SessionUser, reviewId: string, status: "VISIBLE" | "HIDDEN" | "REMOVED", note?: string) {
  const r = await prisma.review.findUnique({ where: { id: reviewId } });
  if (!r) throw notFound("Review not found.");
  await prisma.review.update({ where: { id: r.id }, data: { status, moderationNote: note || null, isReported: false } });
  await recalcTrainerRating(r.trainerId);
  await audit({ actorId: admin.id, action: "REVIEW_MODERATED", targetType: "Review", targetId: r.id, metadata: { from: r.status, to: status, note: note ?? null } });
}
