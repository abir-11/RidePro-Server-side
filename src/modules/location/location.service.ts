import type { z } from "zod";
import { prisma } from "~/config/database";
import { env } from "~/config/env";
import type { SessionUser } from "~/modules/auth/auth.model";
import { audit } from "~/shared/audit";
import { cached } from "~/shared/cache";
import { badRequest, notFound } from "~/shared/errors";
import { slugify } from "~/shared/utils";
import type { locationSchema, locationUpdateSchema } from "./location.validation";

export const getLocationTree = () => cached("locations", env.cacheTtl, ["Division", "District", "Area"], loadLocationTree);

async function loadLocationTree() {
  return prisma.division.findMany({
    where: { isActive: true },
    orderBy: { name: "asc" },
    select: {
      id: true,
      name: true,
      districts: { where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, areas: { where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } } } },
    },
  });
}

export type LocationTree = Awaited<ReturnType<typeof getLocationTree>>;

// ───────────────────────── For administrators ─────────────────────────

export async function createLocation(admin: SessionUser, input: z.output<typeof locationSchema>) {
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
  return row;
}

export async function updateLocation(admin: SessionUser, level: string, id: string, data: z.output<typeof locationUpdateSchema>) {
  let row: { id: string; name: string; isActive: boolean };
  if (level === "division") row = await prisma.division.update({ where: { id }, data });
  else if (level === "district") row = await prisma.district.update({ where: { id }, data });
  else if (level === "area") row = await prisma.area.update({ where: { id }, data });
  else throw badRequest("Unknown location level.");
  await audit({ actorId: admin.id, action: "LOCATION_CHANGED", targetType: level, targetId: row.id, metadata: data });
  return row;
}
