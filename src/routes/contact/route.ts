import { clientIp, created, handler, parseJson } from "~/lib/api";
import { prisma } from "~/lib/prisma";
import { enforceRateLimit } from "~/lib/rate-limit";
import { contactSchema } from "~/lib/validations/misc";
import { notifyAdmins } from "~/services/notifications";

export const POST = handler(async (req) => {
  await enforceRateLimit(`contact:${clientIp(req)}`, 5, 60 * 60);
  const input = await parseJson(req, contactSchema);
  const msg = await prisma.contactMessage.create({ data: { ...input, phone: input.phone || null } });
  await notifyAdmins({ type: "SYSTEM", title: "New contact message", body: `${input.name}: ${input.subject}`, link: "/dashboard/admin/notifications" });
  return created({ id: msg.id });
});
