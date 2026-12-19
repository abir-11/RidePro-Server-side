import { z } from "zod";
import { bdPhone, dateString, id, paged, text } from "~/shared/validation";

export const createBookingSchema = z.object({
  courseId: id,
  areaId: id,
  /** The training bike. Optional, because some courses have no bikes listed. */
  bikeId: id.optional(),
  /** Who the student would like. Left out to let RidePro choose. Only an admin assigns. */
  trainerId: id.optional(),
  date: dateString,
  startMinute: z.number().int().min(0).max(1439),
  contactPhone: bdPhone.optional(),
  messagingConsent: z.boolean().default(false),
  note: text(500).optional(),
});

export const bookingActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("assign"), trainerId: id, note: text(500).optional(), confirm: z.boolean().default(false) }),
  z.object({ action: z.literal("unassign"), note: text(500).optional() }),
  z.object({ action: z.literal("confirm") }),
  z.object({ action: z.literal("change-bike"), bikeId: id.nullable() }),
  z.object({ action: z.literal("schedule"), date: dateString, startMinute: z.number().int().min(0).max(1439) }),
  z.object({ action: z.literal("reject"), reason: z.string().trim().min(3).max(500) }),
  z.object({ action: z.literal("cancel"), reason: z.string().trim().min(3).max(500) }),
  z.object({
    action: z.literal("complete"),
    feedback: text(1000).optional(),
    progressScore: z.number().int().min(0).max(100).optional(),
  }),
]);

export const adminBookingQuery = z.object({
  q: text(40).optional(),
  status: z.enum(["PENDING", "TRAINER_ASSIGNED", "CONFIRMED", "REJECTED", "CANCELLED", "COMPLETED"]).optional(),
  trainerId: id.optional(),
  userId: id.optional(),
  areaId: id.optional(),
  courseId: id.optional(),
  from: dateString.optional(),
  to: dateString.optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export const bookingListQuery = z.object({
  scope: z.enum(["upcoming", "history", "all"]).default("all"),
  status: z.enum(["PENDING", "TRAINER_ASSIGNED", "CONFIRMED", "REJECTED", "CANCELLED", "COMPLETED"]).optional(),
  ...paged(20),
});
