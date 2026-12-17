import { z } from "zod";
import { isDateString } from "../time";

export const id = z.string().min(1).max(40).regex(/^[a-z0-9]+$/i, "Invalid id");
export const text = (max: number) => z.string().trim().max(max);
export const requiredText = (min: number, max: number, label = "This field") =>
  z.string().trim().min(min, `${label} must be at least ${min} characters`).max(max, `${label} is too long`);
export const email = z.string().trim().toLowerCase().email("Enter a valid email address").max(254);
// Bangladesh mobile numbers: 01XXXXXXXXX, optionally with +880 / 880 prefix.
export const bdPhone = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s-]/g, ""))
  .refine((v) => /^(?:\+?880|0)1[3-9]\d{8}$/.test(v), "Enter a valid Bangladesh mobile number (e.g. 01712345678)")
  .transform((v) => "0" + v.slice(-10));
export const password = z
  .string()
  .min(8, "Use at least 8 characters")
  .max(128)
  .regex(/[a-z]/, "Add a lowercase letter")
  .regex(/[A-Z]/, "Add an uppercase letter")
  .regex(/\d/, "Add a number");
export const dateString = z.string().refine(isDateString, "Use the format YYYY-MM-DD");
export const pagination = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export const optionalId = z.preprocess((v) => (v === "" || v == null ? undefined : v), id.optional());
export const csvIds = z.preprocess(
  (v) => (typeof v === "string" ? v.split(",").filter(Boolean) : v),
  z.array(id).max(50).optional(),
);
