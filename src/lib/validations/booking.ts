import { z } from "zod";
import { bdPhone, dateString, id, optionalId, text } from "./common";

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

export const slotsQuerySchema = z.object({
  courseId: id,
  areaId: id,
  date: dateString,
  trainerId: optionalId,
  bikeId: optionalId,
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

export const slotDatesQuerySchema = z.object({ courseId: id, areaId: id, trainerId: optionalId, bikeId: optionalId });
export const courseTrainersQuerySchema = z.object({ courseId: id, areaId: id });

export const paymentSubmissionSchema = z.object({
  transactionId: z
    .string()
    .trim()
    .transform((v) => v.replace(/\s+/g, "").toUpperCase())
    .refine((v) => /^[A-Z0-9]{8,20}$/.test(v), "Enter the transaction ID (TrxID) exactly as bKash shows it"),
  senderNumber: bdPhone,
  reference: text(60).optional(),
});
export const submissionReviewSchema = z
  .object({ decision: z.enum(["verify", "reject"]), note: text(300).optional() })
  .refine((d) => d.decision === "verify" || (d.note?.length ?? 0) >= 3, { message: "Tell the student why", path: ["note"] });
