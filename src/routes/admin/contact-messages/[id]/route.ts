import { z } from "zod";
import { clientIp, handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { notFound } from "~/lib/errors";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";

const body = z.object({ handled: z.boolean() });

/** Marks a public contact-form message as handled (or reopens it). */
export const PATCH = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const { handled } = await parseJson(req, body);
  const r = await prisma.contactMessage.updateMany({ where: { id: params.id }, data: { handledAt: handled ? new Date() : null } });
  if (r.count === 0) throw notFound("Message not found.");
  await audit({ actorId: admin.id, action: "CONTACT_MESSAGE_HANDLED", targetType: "ContactMessage", targetId: params.id, metadata: { handled }, ipAddress: clientIp(req) });
  return ok({ handled });
});

export const DELETE = handler<{ id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const r = await prisma.contactMessage.deleteMany({ where: { id: params.id } });
  if (r.count === 0) throw notFound("Message not found.");
  await audit({ actorId: admin.id, action: "CONTACT_MESSAGE_DELETED", targetType: "ContactMessage", targetId: params.id, ipAddress: clientIp(req) });
  return ok({ deleted: true });
});
