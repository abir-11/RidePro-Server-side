import { created, handler, parseJson } from "~/lib/api";
import { audit } from "~/lib/audit";
import { prisma } from "~/lib/prisma";
import { requireUser } from "~/lib/session";
import { slugify } from "~/lib/utils";
import { locationSchema } from "~/lib/validations/misc";
import { notFound } from "~/lib/errors";

export const POST = handler(async (req) => {
  const admin = await requireUser(["ADMIN"]);
  const input = await parseJson(req, locationSchema);
  let row: { id: string; name: string };
  if (input.level === "division") row = await prisma.division.create({ data: { name: input.name, slug: slugify(input.name) } });
  else if (input.level === "district") {
    const div = await prisma.division.findUnique({ where: { id: input.parentId } });
    if (!div) throw notFound("Division not found.");
    row = await prisma.district.create({ data: { name: input.name, divisionId: div.id, slug: slugify(`${div.name}-${input.name}`) } });
  } else {
    const dis = await prisma.district.findUnique({ where: { id: input.parentId } });
    if (!dis) throw notFound("District not found.");
    row = await prisma.area.create({ data: { name: input.name, districtId: dis.id, slug: slugify(`${dis.name}-${input.name}`) } });
  }
  await audit({ actorId: admin.id, action: "LOCATION_CHANGED", targetType: input.level, targetId: row.id, metadata: { created: row.name } });
  return created(row);
});

