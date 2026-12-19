import { z } from "zod";
import { dateString, id, paged, requiredText, searchText, text } from "~/shared/validation";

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

export const adminTrainerListQuery = z.object({ q: searchText, status: z.enum(["active", "suspended", "unverified"]).optional(), ...paged(20) });
