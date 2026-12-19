import { z } from "zod";
import { bdPhone } from "~/shared/validation";

export const platformSettingsSchema = z.object({
  cancellationWindowHours: z.number().int().min(0).max(168),
  platformFeePercent: z.number().min(0).max(50),
  bookingHorizonDays: z.number().int().min(7).max(120),
  minLeadHours: z.number().int().min(0).max(72),
});

export const messagingSettingsSchema = z.object({
  whatsappLink: z
    .string()
    .trim()
    .max(200)
    .refine((v) => /^https:\/\/(wa\.me|api\.whatsapp\.com)\/\S+$/.test(v), "Use a https://wa.me/ link"),
  whatsappEnabled: z.boolean(),
  smsEnabled: z.boolean(),
  adminAlertPhone: z.union([bdPhone, z.literal("")]),
});
