import { Router } from "express";
import { requireAuth } from "~/middlewares/auth.middleware";
import { limitByIp } from "~/middlewares/rate-limit.middleware";
import { validate } from "~/middlewares/validate.middleware";
import * as c from "./site.controller";
import { contactHandledSchema, contactSchema, contentSchema } from "./site.validation";

/** Texts of the public website, and its contact form. */
export const siteRoutes = Router();

siteRoutes.get("/site", c.info);
siteRoutes.post("/contact", limitByIp("contact", 5, 60 * 60), validate({ body: contactSchema }), c.contact);

siteRoutes.get("/admin/content", requireAuth("ADMIN"), c.getContent);
siteRoutes.put("/admin/content", requireAuth("ADMIN"), validate({ body: contentSchema }), c.updateContent);
siteRoutes.patch("/admin/contact-messages/:id", requireAuth("ADMIN"), validate({ body: contactHandledSchema }), c.setContactHandled);
siteRoutes.delete("/admin/contact-messages/:id", requireAuth("ADMIN"), c.deleteContactMessage);
