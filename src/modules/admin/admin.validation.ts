import { z } from "zod";
import { LICENSE_CATEGORIES, SPECIALIZATIONS } from "~/modules/trainer/trainer.validation";
import { bdPhone, email, id, paged, requiredText, text } from "~/shared/validation";

export const adminUserSchema = z.object({ name: requiredText(2, 80, "Name"), email, phone: z.union([bdPhone, z.literal("")]).optional() });

export const adminTrainerSchema = z.object({
  name: requiredText(2, 80, "Name"),
  email,
  phone: bdPhone,
  headline: requiredText(5, 120, "Headline"),
  bio: requiredText(50, 2000, "Biography"),
  gender: z.enum(["MALE", "FEMALE", "OTHER"]).nullable().optional(),
  drivingYears: z.number().int().min(0).max(60),
  teachingYears: z.number().int().min(0).max(60),
  licenseNumber: z.string().trim().min(5).max(40).regex(/^[A-Za-z0-9\-/ ]+$/, "Use letters, numbers, - and / only"),
  licenseCategory: z.enum(LICENSE_CATEGORIES),
  licenseVerified: z.boolean(),
  specializations: z.array(z.enum(SPECIALIZATIONS)).min(1, "Choose at least one").max(8),
  areaIds: z.array(id).min(1, "Choose at least one area").max(20),
  courseIds: z.array(id).min(1, "Choose at least one course").max(50),
  workingDays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
});

export const userStatusSchema = z.object({ status: z.enum(["ACTIVE", "SUSPENDED"]), reason: text(500).optional() });

export const trainerAdminSchema = z.object({
  isSuspended: z.boolean().optional(),
  licenseVerified: z.boolean().optional(),
  reason: text(500).optional(),
});

export const auditLogQuery = z.object({ action: z.string().max(60).optional(), ...paged(30) });
