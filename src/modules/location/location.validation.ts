import { z } from "zod";
import { id, requiredText } from "~/shared/validation";

export const locationSchema = z.discriminatedUnion("level", [
  z.object({ level: z.literal("division"), name: requiredText(2, 60, "Name") }),
  z.object({ level: z.literal("district"), name: requiredText(2, 60, "Name"), parentId: id }),
  z.object({ level: z.literal("area"), name: requiredText(2, 60, "Name"), parentId: id }),
]);

export const locationUpdateSchema = z.object({ name: z.string().trim().min(2).max(60).optional(), isActive: z.boolean().optional() });
