import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { limitByUser } from "~/middlewares/rate-limit.middleware";
import { upload } from "~/middlewares/upload.middleware";
import { validate } from "~/middlewares/validate.middleware";
import * as c from "./application.controller";
import { adminNoteSchema, applicationDecisionSchema, applicationListQuery, applicationSchema, documentReviewSchema } from "./application.validation";

/** Applications to become a trainer, with their private documents. */
export const applicationRoutes = Router();

applicationRoutes.get("/trainer-applications", requireAuth(), c.listMine);
applicationRoutes.post("/trainer-applications", requireAuth("USER"), limitByUser("application-save", 30, 60 * 60), validate({ body: applicationSchema }), c.save);
applicationRoutes.get("/trainer-applications/documents/:docId", requireAuth(), c.viewDocument);
applicationRoutes.delete("/trainer-applications/documents/:docId", requireAuth("USER"), c.deleteDocument);
applicationRoutes.post("/trainer-applications/:id/documents", requireAuth("USER"), limitByUser("doc-upload", 30, 60 * 60), upload, c.uploadDocument);
applicationRoutes.post("/trainer-applications/:id/submit", requireAuth("USER"), c.submit);

applicationRoutes.get("/admin/applications", requireAuth("ADMIN"), validate({ query: applicationListQuery }), c.list);
applicationRoutes.get("/admin/applications/:id", requireAuth("ADMIN"), c.get);
applicationRoutes.patch("/admin/applications/:id", requireAuth("ADMIN"), validate({ body: applicationDecisionSchema }), c.decide);
applicationRoutes.post("/admin/applications/:id/notes", requireAuth("ADMIN"), validate({ body: adminNoteSchema }), c.addNote);
applicationRoutes.patch("/admin/documents/:id", requireAuth("ADMIN"), validate({ body: documentReviewSchema }), c.reviewDocument);
