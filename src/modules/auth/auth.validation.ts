import { z } from "zod";
import { email, password, requiredText } from "~/shared/validation";

const mismatch = { message: "Passwords do not match", path: ["confirmPassword"] };

/** The same rules run in the browser (frontend/src/lib/validations/auth.ts). */
export const registerSchema = z
  .object({ name: requiredText(2, 80, "Name"), email, password, confirmPassword: z.string(), next: z.string().max(300).nullish() })
  .refine((d) => d.password === d.confirmPassword, mismatch);

export const loginSchema = z.object({ email, password: z.string().min(1, "Enter your password").max(200), next: z.string().max(300).nullish() });

export const codeSchema = z.object({ code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code") });

export const forgotPasswordSchema = z.object({ email });

const token = z.string().min(20).max(200);

export const tokenSchema = z.object({ token });

export const resetPasswordSchema = z.object({ token, password, confirmPassword: z.string() }).refine((d) => d.password === d.confirmPassword, mismatch);

export const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(200), newPassword: password, confirmPassword: z.string() }).refine((d) => d.newPassword === d.confirmPassword, mismatch);
