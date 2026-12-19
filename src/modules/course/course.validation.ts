import { z } from "zod";
import { id, requiredText, text } from "~/shared/validation";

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
