import { z } from "zod";
import { bdPhone, email, requiredText, text } from "~/shared/validation";

export const contactSchema = z.object({
  name: requiredText(2, 80, "Name"),
  email,
  phone: z.union([bdPhone, z.literal("")]).optional(),
  subject: requiredText(3, 120, "Subject"),
  message: requiredText(10, 3000, "Message"),
});

/** Website texts an administrator can change without a new release. The defaults are the original texts. */
export const contentSchema = z.object({
  hero: z.object({ title: requiredText(5, 120, "Headline"), text: requiredText(10, 400, "Intro text") }),
  contact: z.object({ phone: text(40), email: z.union([email, z.literal("")]), address: text(200), hours: text(120), support: text(500) }),
  trainerCta: z.object({ title: requiredText(5, 120, "Title"), text: requiredText(10, 400, "Text") }),
  faqs: z.array(z.object({ group: requiredText(2, 40, "Group"), q: requiredText(5, 200, "Question"), a: requiredText(5, 1000, "Answer") })).max(40),
});

export type SiteContent = z.infer<typeof contentSchema>;

export const contactHandledSchema = z.object({ handled: z.boolean() });
