import { z } from "zod";
import { dateString, id, optionalId, text } from "~/shared/validation";

export const slotsQuerySchema = z.object({
  courseId: id,
  areaId: id,
  date: dateString,
  trainerId: optionalId,
  bikeId: optionalId,
});

export const slotDatesQuerySchema = z.object({ courseId: id, areaId: id, trainerId: optionalId, bikeId: optionalId });

export const courseTrainersQuerySchema = z.object({ courseId: id, areaId: id });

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

export const courseAreasQuerySchema = z.object({ courseId: id });
