import { z } from "zod";
import { LICENSE_CATEGORIES, SPECIALIZATIONS } from "~/modules/trainer/trainer.validation";
import { bdPhone, dateString, email, id, paged, requiredText, searchText, text } from "~/shared/validation";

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

export const applicationListQuery = z.object({ status: z.enum(["DRAFT", "SUBMITTED", "UNDER_REVIEW", "APPROVED", "REJECTED", "RESUBMISSION_REQUIRED"]).optional(), q: searchText, ...paged(20) });
