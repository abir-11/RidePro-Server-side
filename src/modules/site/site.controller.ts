import { getWhatsappLink } from "~/modules/settings/settings.service";
import { clientIp } from "~/shared/client-ip";
import { bodyOf, controller, created, ok, userOf } from "~/shared/http";
import * as site from "./site.service";
import type { contactHandledSchema, contactSchema, contentSchema } from "./site.validation";

/** Public contact settings used across the website. */
export const info = controller(async () => ok({ whatsappLink: await getWhatsappLink() }, undefined, { headers: { "Cache-Control": "public, max-age=60" } }));

export const contact = controller(async (req) => created(await site.receiveContactMessage(bodyOf<typeof contactSchema>(req))));

// ───────────────────────── For administrators ─────────────────────────

export const getContent = controller(async () => ok(await site.getContent()));

export const updateContent = controller(async (req) => {
  const input = bodyOf<typeof contentSchema>(req);
  await site.updateContent(userOf(req), input);
  return ok(input);
});

export const setContactHandled = controller(async (req) => {
  const { handled } = bodyOf<typeof contactHandledSchema>(req);
  await site.setContactHandled(userOf(req), req.params.id!, handled, clientIp(req));
  return ok({ handled });
});

export const deleteContactMessage = controller(async (req) => {
  await site.deleteContactMessage(userOf(req), req.params.id!, clientIp(req));
  return ok({ deleted: true });
});
