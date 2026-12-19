import { z } from "zod";
import { isDateString } from "./time";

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

/** bcrypt only reads the first 72 bytes of a password, so longer ones are refused instead of cut. */
export const password = z
  .string()
  .min(8, "Use at least 8 characters")
  .regex(/[a-z]/, "Add a lowercase letter")
  .regex(/[A-Z]/, "Add an uppercase letter")
  .regex(/\d/, "Add a number")
  .regex(/[^A-Za-z0-9\s]/, "Add a symbol, such as ! or @")
  .refine((v) => new TextEncoder().encode(v).length <= 72, "Use at most 72 characters");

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

export const flag = z.enum(["0", "1"]).optional().transform((v) => v === "1");

/** `page` and `pageSize` of a list, with its own default size. */
export const paged = (size: number, max = 100) => ({ page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(max).default(size) });

/** Skip and take of one page, for Prisma. */
export const slice = (f: { page: number; pageSize: number }) => ({ skip: (f.page - 1) * f.pageSize, take: f.pageSize });

export const searchText = z.string().trim().max(80).optional();

export const beforeQuerySchema = z.object({ before: optionalId });
