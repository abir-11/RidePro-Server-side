import { clientIp, created, handler, parseJson } from "~/lib/api";
import { env } from "~/lib/env";
import { kickEmails, queueEventMail } from "~/services/mailer";
import { prisma } from "~/lib/prisma";
import { enforceRateLimit } from "~/lib/rate-limit";
import { contactSchema } from "~/lib/validations/misc";
import { notifyAdmins } from "~/services/notifications";

export const POST = handler(async (req) => {
  await enforceRateLimit(`contact:${clientIp(req)}`, 5, 60 * 60);
  const input = await parseJson(req, contactSchema);
  const msg = await prisma.$transaction(async (tx) => {
    const msg = await tx.contactMessage.create({ data: { ...input, phone: input.phone || null } });
    await notifyAdmins({ type: "CONTACT_MESSAGE", title: "New contact message", body: `${input.name}: ${input.subject}`, link: "/dashboard/admin/contact-messages" }, tx);
    // The message text is not repeated: anyone can type a stranger's address into this form.
    await queueEventMail({ key: `contact:${msg.id}`, event: "contact.received", to: input.email, subject: "We received your message", content: { title: "Thanks for writing to RidePro", lines: ["We received your message and will answer within one working day.", "If you did not contact us, you can ignore this email."], cta: { label: "Visit RidePro", url: env.appUrl } } }, tx);
    return msg;
  });
  await kickEmails();
  return created({ id: msg.id });
});
