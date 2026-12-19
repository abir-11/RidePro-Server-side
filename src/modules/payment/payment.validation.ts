import { z } from "zod";
import { bdPhone, paged, requiredText, text } from "~/shared/validation";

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

export const paymentUpdateSchema = z.object({
  status: z.enum(["UNPAID", "VERIFIED", "REFUNDED"]).optional(),
  payoutStatus: z.enum(["PENDING", "PAID"]).optional(),
  method: z.enum(["CASH", "BKASH", "NAGAD", "BANK_TRANSFER", "CARD"]).optional(),
  reference: text(100).optional(),
});

export const paymentSettingsSchema = z
  .object({
    isActive: z.boolean(),
    bkashNumber: z.union([bdPhone, z.literal("")]),
    accountType: z.enum(["PERSONAL", "AGENT", "MERCHANT"]),
    instructions: requiredText(10, 1500, "Instructions"),
  })
  .refine((d) => !d.isActive || d.bkashNumber !== "", { message: "Add the bKash number before turning payments on", path: ["bkashNumber"] });

export const paymentListQuery = z.object({ status: z.enum(["UNPAID", "PAYMENT_SUBMITTED", "VERIFIED", "REJECTED", "REFUNDED"]).optional(), payoutStatus: z.enum(["PENDING", "PAID"]).optional(), ...paged(20) });
