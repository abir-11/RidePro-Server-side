import { z } from "zod";
import { flag, id, optionalId, paged, requiredText, searchText, text } from "~/shared/validation";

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

export const bikeListQuery = z.object({ q: searchText, status: z.enum(["AVAILABLE", "MAINTENANCE", "ARCHIVED"]).optional(), categoryId: optionalId, deleted: flag, ...paged(20) });

export const bikeActionSchema = z.object({ action: z.literal("restore") });
