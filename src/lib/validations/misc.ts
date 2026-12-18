import { z } from "zod";
import { bdPhone, dateString, email, id, requiredText, text } from "./common";
import { LICENSE_CATEGORIES, SPECIALIZATIONS } from "./trainer";

export const reviewSchema = z.object({
  bookingId: id,
  rating: z.number().int().min(1).max(5),
  behaviorRating: z.number().int().min(1).max(5),
  comment: requiredText(10, 1500, "Review"),
});

export const reportReviewSchema = z.object({ reason: z.string().trim().min(5).max(500) });
export const moderateReviewSchema = z.object({ status: z.enum(["VISIBLE", "HIDDEN", "REMOVED"]), note: text(500).optional() });

export const profileSchema = z.object({
  name: requiredText(2, 80, "Name"),
  email,
  phone: bdPhone,
  address: text(300).optional(),
  preferredAreaId: id.nullable().optional(),
  dateOfBirth: dateString.nullable().optional(),
  gender: z.enum(["MALE", "FEMALE", "OTHER"]).nullable().optional(),
  bio: text(500).optional(),
});

export const settingsSchema = z.object({ emailNotifications: z.boolean() });

export const contactSchema = z.object({
  name: requiredText(2, 80, "Name"),
  email,
  phone: z.union([bdPhone, z.literal("")]).optional(),
  subject: requiredText(3, 120, "Subject"),
  message: requiredText(10, 3000, "Message"),
});

export const announcementSchema = z
  .object({
    title: requiredText(3, 120, "Title"),
    body: requiredText(5, 2000, "Message"),
    audience: z.enum(["ALL", "USERS", "TRAINERS", "SPECIFIC"]),
    recipientEmails: z.array(z.string().trim().toLowerCase().email()).max(200).optional(),
  })
  .refine((d) => d.audience !== "SPECIFIC" || (d.recipientEmails?.length ?? 0) > 0, {
    message: "Add at least one recipient email",
    path: ["recipientEmails"],
  });

export const courseSchema = z.object({
    categoryId: id,
    title: requiredText(3, 120, "Title"),
    summary: requiredText(10, 300, "Summary"),
    description: requiredText(20, 5000, "Description"),
    level: z.enum(["BEGINNER", "INTERMEDIATE", "ADVANCED"]),
    totalSessions: z.number().int().min(1).max(100),
    sessionMinutes: z.number().int().min(30).max(240),
    price: z.number().min(1, "Enter a price").max(500000),
    isFeatured: z.boolean().default(false),
    sortOrder: z.number().int().min(0).max(1000).default(0),
    highlights: z.array(z.string().trim().min(2).max(80)).max(8),
    status: z.enum(["ACTIVE", "ARCHIVED"]).default("ACTIVE"),
  });

export const categorySchema = z.object({
  name: requiredText(2, 60, "Name"),
  description: text(300).optional(),
  vehicleType: z.enum(["CAR", "MOTORBIKE", "BICYCLE", "SCOOTER"]),
  status: z.enum(["ACTIVE", "ARCHIVED"]).default("ACTIVE"),
  sortOrder: z.number().int().min(0).max(1000).default(0),
});

export const bikeSchema = z.object({
  categoryId: id,
  name: requiredText(2, 80, "Name"),
  brand: requiredText(2, 60, "Brand"),
  model: requiredText(1, 60, "Model"),
  year: z.number().int().min(1990).max(2100).nullable().optional(),
  engine: text(40).optional(),
  transmission: text(40).optional(),
  summary: requiredText(10, 300, "Summary"),
  description: requiredText(20, 5000, "Description"),
  features: z.array(z.string().trim().min(2).max(80)).max(12),
  status: z.enum(["AVAILABLE", "MAINTENANCE", "ARCHIVED"]).default("AVAILABLE"),
  isFeatured: z.boolean().default(false),
  sortOrder: z.number().int().min(0).max(1000).default(0),
});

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

export const chatMessageSchema = z.object({ body: z.string().trim().min(1, "Write a message").max(2000, "Keep messages under 2000 characters") });

export const locationSchema = z.discriminatedUnion("level", [
  z.object({ level: z.literal("division"), name: requiredText(2, 60, "Name") }),
  z.object({ level: z.literal("district"), name: requiredText(2, 60, "Name"), parentId: id }),
  z.object({ level: z.literal("area"), name: requiredText(2, 60, "Name"), parentId: id }),
]);

export const paymentUpdateSchema = z.object({
  status: z.enum(["UNPAID", "VERIFIED", "REFUNDED"]).optional(),
  payoutStatus: z.enum(["PENDING", "PAID"]).optional(),
  method: z.enum(["CASH", "BKASH", "NAGAD", "BANK_TRANSFER", "CARD"]).optional(),
  reference: text(100).optional(),
});

export const userStatusSchema = z.object({ status: z.enum(["ACTIVE", "SUSPENDED"]), reason: text(500).optional() });
export const trainerAdminSchema = z.object({
  isSuspended: z.boolean().optional(),
  licenseVerified: z.boolean().optional(),
  reason: text(500).optional(),
});

export const platformSettingsSchema = z.object({
  cancellationWindowHours: z.number().int().min(0).max(168),
  platformFeePercent: z.number().min(0).max(50),
  bookingHorizonDays: z.number().int().min(7).max(120),
  minLeadHours: z.number().int().min(0).max(72),
});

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

export const paymentSettingsSchema = z
  .object({
    isActive: z.boolean(),
    bkashNumber: z.union([bdPhone, z.literal("")]),
    accountType: z.enum(["PERSONAL", "AGENT", "MERCHANT"]),
    instructions: requiredText(10, 1500, "Instructions"),
  })
  .refine((d) => !d.isActive || d.bkashNumber !== "", { message: "Add the bKash number before turning payments on", path: ["bkashNumber"] });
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
export const messageActionSchema = z.object({ action: z.enum(["retry", "mark-sent"]) });
