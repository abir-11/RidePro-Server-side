import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { limitByUser } from "~/middlewares/rate-limit.middleware";
import { upload } from "~/middlewares/upload.middleware";
import { validate } from "~/middlewares/validate.middleware";
import * as c from "./payment.controller";
import { paymentListQuery, paymentSettingsSchema, paymentSubmissionSchema, paymentUpdateSchema, submissionReviewSchema } from "./payment.validation";

export const paymentRoutes = Router();

paymentRoutes.get("/bookings/:id/payment", requireAuth("USER"), c.forBooking);
paymentRoutes.post("/bookings/:id/payment", requireAuth("USER"), limitByUser("payment", 10, 60 * 60), validate({ body: paymentSubmissionSchema }), c.submit);
paymentRoutes.get("/payments", requireAuth("TRAINER"), c.earnings);
paymentRoutes.get("/payment-assets/bkash-qr", c.qr);

paymentRoutes.get("/admin/payments", requireAuth("ADMIN"), validate({ query: paymentListQuery }), c.list);
paymentRoutes.patch("/admin/payments/:id", requireAuth("ADMIN"), validate({ body: paymentUpdateSchema }), c.update);
paymentRoutes.patch("/admin/payment-submissions/:id", requireAuth("ADMIN"), validate({ body: submissionReviewSchema }), c.review);
paymentRoutes.put("/admin/payment-settings", requireAuth("ADMIN"), validate({ body: paymentSettingsSchema }), c.updateSettings);
paymentRoutes.get("/admin/payment-settings/qr", requireAuth("ADMIN"), c.previewQr);
paymentRoutes.post("/admin/payment-settings/qr", requireAuth("ADMIN"), limitByUser("payment-qr", 20, 60 * 60), upload, c.replaceQr);
