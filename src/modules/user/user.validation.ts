import { z } from "zod";
import { bdPhone, dateString, email, id, paged, requiredText, searchText, text } from "~/shared/validation";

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

export const userListQuery = z.object({ q: searchText, role: z.enum(["USER", "TRAINER", "ADMIN"]).optional(), status: z.enum(["ACTIVE", "SUSPENDED"]).optional(), ...paged(20) });

export const userActionSchema = z.discriminatedUnion("action", [z.object({ action: z.literal("restore") }), z.object({ action: z.literal("moderator"), allowed: z.boolean() })]);
