import { z } from "zod";
import { handler, ok, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { badRequest } from "~/lib/errors";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";

const body = z.object({ name: z.string().trim().min(2).max(60).optional(), isActive: z.boolean().optional() });

export const PATCH = handler<{ level: string; id: string }>(async (req, { params }) => {
  const admin = await requireUser(["ADMIN"]);
  const data = await parseJson(req, body);
  let row: { id: string; name: string; isActive: boolean };
  if (params.level === "division") row = await prisma.division.update({ where: { id: params.id }, data });
  else if (params.level === "district") row = await prisma.district.update({ where: { id: params.id }, data });
  else if (params.level === "area") row = await prisma.area.update({ where: { id: params.id }, data });
  else throw badRequest("Unknown location level.");
  await audit({ actorId: admin.id, action: "LOCATION_CHANGED", targetType: params.level, targetId: row.id, metadata: data });
  return ok(row);
});
