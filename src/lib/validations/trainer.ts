import { z } from "zod";
import { bdPhone, dateString, email, id, requiredText, text } from "./common";

export const LICENSE_CATEGORIES = ["Light (Car/Jeep/Microbus)", "Motorcycle", "Light + Motorcycle", "Medium", "Heavy", "Professional"] as const;
export const SPECIALIZATIONS = [
  "Basic Car Driving",
  "Advanced Car Driving",
  "Manual Transmission",
  "Automatic Transmission",
  "Motorbike Training",
  "Scooter Training",
  "Cycle Training",
  "Highway Driving",
  "Parking & Reversing",
  "Driving Test Preparation",
  "Women-only Training",
  "Defensive Driving",
] as const;

export const documentTypeSchema = z.enum(["NID", "DRIVING_LICENSE", "PROFILE_PHOTO", "CERTIFICATE", "TRAINING_QUALIFICATION", "EXPERIENCE_CERTIFICATE", "OTHER"]);
const documentRule = z.enum(["REQUIRED", "OPTIONAL", "HIDDEN"]);
/** The admin's checklist. A licence is always needed because only licence-verified trainers can be assigned. */
export const applicationSettingsSchema = z.object({
  documents: z.object({ NID: documentRule, DRIVING_LICENSE: z.literal("REQUIRED"), PROFILE_PHOTO: documentRule, CERTIFICATE: documentRule, TRAINING_QUALIFICATION: documentRule, EXPERIENCE_CERTIFICATE: documentRule, OTHER: z.enum(["OPTIONAL", "HIDDEN"]) }),
  dateOfBirth: documentRule,
});

export const applicationSchema = z.object({
  fullName: requiredText(2, 80, "Full name"),
  email,
  phone: bdPhone,
  dateOfBirth: dateString.refine((d) => {
    const age = (Date.now() - Date.parse(d)) / (365.25 * 24 * 3600 * 1000);
    return age >= 21 && age <= 80;
  }, "Trainers must be at least 21 years old").nullish(),
  gender: z.enum(["MALE", "FEMALE", "OTHER"]),
  address: requiredText(5, 300, "Address"),
  divisionId: id,
  districtId: id,
  areaId: id,
  drivingYears: z.coerce.number().int().min(2, "At least 2 years of driving experience is required").max(60),
  teachingYears: z.coerce.number().int().min(0).max(60),
  licenseNumber: z.string().trim().min(5).max(40).regex(/^[A-Za-z0-9\-/ ]+$/, "Use letters, numbers, - and / only"),
  licenseCategory: z.enum(LICENSE_CATEGORIES),
  specializations: z.array(z.enum(SPECIALIZATIONS)).min(1, "Choose at least one").max(8),
  preferredAreaIds: z.array(id).min(1, "Choose at least one training location").max(10),
  workingDays: z.array(z.number().int().min(0).max(6)).min(1, "Choose at least one day").max(7),
  bio: requiredText(50, 1500, "Biography"),
  previousExperience: text(1500).optional(),
  qualifications: text(1000).optional(),
});
export type ApplicationInput = z.infer<typeof applicationSchema>;

export const applicationDecisionSchema = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("UNDER_REVIEW"), note: text(1000).optional() }),
  z.object({ decision: z.literal("APPROVED"), note: text(1000).optional(), pricePerSession: z.number().min(100).max(50000).optional() }),
  z.object({ decision: z.literal("REJECTED"), reason: z.string().trim().min(5).max(1000) }),
  z.object({ decision: z.literal("RESUBMISSION_REQUIRED"), reason: z.string().trim().min(5).max(1000), documents: z.array(documentTypeSchema).max(7).optional() }),
]);

export const adminNoteSchema = z.object({ note: z.string().trim().min(1).max(2000) });

export const documentReviewSchema = z.object({
  status: z.enum(["VERIFIED", "REJECTED"]),
  note: text(500).optional(),
});

export const availabilityRuleSchema = z
  .object({
    dayOfWeek: z.number().int().min(0).max(6),
    startMinute: z.number().int().min(0).max(1439),
    endMinute: z.number().int().min(1).max(1440),
    slotMinutes: z.number().int().min(30).max(240),
    bufferMinutes: z.number().int().min(0).max(120).default(0),
    breakStartMinute: z.number().int().min(0).max(1440).nullable().optional(),
    breakEndMinute: z.number().int().min(0).max(1440).nullable().optional(),
  })
  .refine((r) => r.endMinute > r.startMinute, { message: "End time must be after start time", path: ["endMinute"] })
  .refine((r) => r.endMinute - r.startMinute >= r.slotMinutes, { message: "Window is shorter than one session", path: ["endMinute"] })
  .refine(
    (r) =>
      (r.breakStartMinute == null && r.breakEndMinute == null) ||
      (r.breakStartMinute != null && r.breakEndMinute != null && r.breakEndMinute > r.breakStartMinute &&
        r.breakStartMinute >= r.startMinute && r.breakEndMinute <= r.endMinute),
    { message: "Break must sit inside working hours", path: ["breakStartMinute"] },
  );

export const availabilityReplaceSchema = z.object({ rules: z.array(availabilityRuleSchema).max(42) });

export const slotOverrideSchema = z
  .object({
    date: dateString,
    type: z.enum(["EXTRA", "BLOCKED"]),
    startMinute: z.number().int().min(0).max(1439).default(0),
    endMinute: z.number().int().min(1).max(1440).default(1440),
    reason: text(200).optional(),
  })
  .refine((r) => r.endMinute > r.startMinute, { message: "End time must be after start time", path: ["endMinute"] });

export const trainerProfileSchema = z.object({
  headline: requiredText(5, 120, "Headline"),
  bio: requiredText(50, 2000, "Biography"),
  sessionMinutes: z.number().int().min(30).max(240),
  showContact: z.boolean(),
  isAcceptingBookings: z.boolean(),
  languages: z.array(z.string().trim().min(2).max(30)).max(6),
  specializations: z.array(z.enum(SPECIALIZATIONS)).min(1).max(8),
});

export const trainerLocationSchema = z.object({ areaId: id, meetingPoint: text(200).optional() });
export const trainerCourseSchema = z.object({ courseId: id, isActive: z.boolean().default(true) });

export const trainerSearchSchema = z.object({
  divisionId: id.optional(),
  districtId: id.optional(),
  areaId: id.optional(),
  q: text(80).optional(),
  courseId: id.optional(),
  categoryId: id.optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  minExperience: z.coerce.number().int().min(0).max(60).optional(),
  gender: z.enum(["MALE", "FEMALE"]).optional(),
  date: dateString.optional(),
  timeOfDay: z.enum(["morning", "afternoon", "evening"]).optional(),
  sort: z.enum(["rating", "experience", "popular"]).default("rating"),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(48).default(12),
});
export type TrainerSearchInput = z.infer<typeof trainerSearchSchema>;
