import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { limitByIp, limitByUser } from "~/middlewares/rate-limit.middleware";
import { validate } from "~/middlewares/validate.middleware";
import * as c from "./auth.controller";
import { changePasswordSchema, codeSchema, forgotPasswordSchema, loginSchema, registerSchema, resetPasswordSchema, tokenSchema } from "./auth.validation";

export const authRoutes = Router();

authRoutes.post("/auth/register", limitByIp("register", 10, 60 * 60), validate({ body: registerSchema }), c.register);
authRoutes.post("/auth/login", validate({ body: loginSchema }), c.login);
authRoutes.post("/auth/logout", c.logout);
authRoutes.post("/auth/refresh", limitByIp("refresh", 120, 60), c.refresh);
authRoutes.get("/auth/session", c.session);

authRoutes.get("/auth/otp", c.otpStatus);
authRoutes.post("/auth/otp/resend", limitByIp("otp-resend", 20, 60 * 60), c.otpResend);
authRoutes.post("/auth/otp/verify", validate({ body: codeSchema }), c.otpVerify);

authRoutes.get("/auth/google", c.googleStart);
authRoutes.get("/auth/google/callback", c.googleCallback);

authRoutes.post("/auth/forgot-password", validate({ body: forgotPasswordSchema }), c.forgotPassword);
authRoutes.post("/auth/reset-password", limitByIp("reset", 10, 60 * 15), validate({ body: resetPasswordSchema }), c.resetPassword);
authRoutes.post("/users/me/password", requireAuth(), limitByUser("change-password", 5, 60 * 15), validate({ body: changePasswordSchema }), c.changePassword);

authRoutes.post("/auth/resend-verification", requireAuth(), limitByUser("resend-verify", 3, 60 * 60), c.resendVerification);
authRoutes.post("/auth/verify-email", limitByIp("verify", 20, 60 * 15), validate({ body: tokenSchema }), c.verifyEmail);

authRoutes.get("/auth/activate", limitByIp("activate", 30, 60 * 15), validate({ query: tokenSchema }), c.activationInfo);
authRoutes.post("/auth/activate", limitByIp("activate", 30, 60 * 15), validate({ body: resetPasswordSchema }), c.activate);
