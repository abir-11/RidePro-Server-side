import { handler, ok } from "~/lib/api";
import { getWhatsappLink } from "~/services/settings";

/** Public contact settings used across the website. */
export const GET = handler(async () => ok({ whatsappLink: await getWhatsappLink() }, undefined, 200, { "Cache-Control": "public, max-age=60" }));
