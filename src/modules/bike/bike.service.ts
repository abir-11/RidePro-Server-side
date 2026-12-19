import type { Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "~/config/database";
import { env } from "~/config/env";
import type { SessionUser } from "~/modules/auth/auth.model";
import { ACTIVE_STATUSES, assignableTrainerWhere } from "~/modules/availability/availability.service";
import { audit } from "~/shared/audit";
import { cached } from "~/shared/cache";
import { conflict, notFound } from "~/shared/errors";
import { deleteStoredFile, saveFile, type ValidatedFile } from "~/shared/storage";
import { slugify, toNumber } from "~/shared/utils";
import type { bikeSchema } from "./bike.validation";

/** Bike photos are public and served by one endpoint; the storage key never leaves the server. */
export const bikeImageUrl = (b: { id: string; imageKey: string | null; updatedAt: Date | string }) => (b.imageKey ? `/api/bikes/${b.id}/image?v=${new Date(b.updatedAt).getTime()}` : null);

const cardSelect = {
  id: true, name: true, slug: true, brand: true, model: true, year: true, engine: true, transmission: true, summary: true, status: true, isFeatured: true, sortOrder: true, imageKey: true, updatedAt: true,
  category: { select: { id: true, name: true, slug: true, vehicleType: true } },
} satisfies Prisma.BikeSelect;

const toCard = ({ imageKey, updatedAt, ...b }: Prisma.BikeGetPayload<{ select: typeof cardSelect }>) => ({ ...b, imageUrl: bikeImageUrl({ id: b.id, imageKey, updatedAt }), available: b.status === "AVAILABLE" });

export type BikeCard = ReturnType<typeof toCard>;

const publicBikeWhere: Prisma.BikeWhereInput = { deletedAt: null, status: { not: "ARCHIVED" }, category: { status: "ACTIVE" } };

const ORDER: Prisma.BikeOrderByWithRelationInput[] = [{ status: "asc" }, { isFeatured: "desc" }, { sortOrder: "asc" }, { name: "asc" }];

/** Every bike the website shows. The homepage, the bike list and the booking steps all read this. */
export const getPublicBikes = () =>
  cached("bikes", env.cacheTtl, ["Bike", "CourseCategory"], async () => (await prisma.bike.findMany({ where: publicBikeWhere, select: cardSelect, orderBy: ORDER })).map(toCard));

/** One bike with the courses it can be booked for and the trainers who teach that kind of vehicle. */
export const getPublicBike = (slug: string) => cached(`bike:${slug}`, 60, ["Bike", "CourseCategory", "Course", "TrainerProfile", "TrainerCourse", "TrainerLocation", "User", "Area"], () => loadPublicBike(slug));

async function loadPublicBike(slug: string) {
  const b = await prisma.bike.findFirst({ where: { ...publicBikeWhere, slug }, select: { ...cardSelect, description: true, features: true } });
  if (!b) throw notFound("Bike not found.");
  const { description, features, ...card } = b;
  const [courses, trainers, others] = await Promise.all([
    prisma.course.findMany({ where: { categoryId: b.category.id, status: "ACTIVE", deletedAt: null }, orderBy: [{ sortOrder: "asc" }, { price: "asc" }], select: { id: true, title: true, slug: true, summary: true, level: true, totalSessions: true, sessionMinutes: true, price: true } }),
    prisma.trainerProfile.findMany({
      where: { ...assignableTrainerWhere, isAcceptingBookings: true, courses: { some: { isActive: true, course: { category: { vehicleType: b.category.vehicleType } } } } },
      orderBy: [{ ratingAvg: "desc" }, { completedSessions: "desc" }],
      take: 6,
      select: { id: true, slug: true, headline: true, ratingAvg: true, ratingCount: true, teachingYears: true, user: { select: { id: true, name: true, avatarKey: true } }, locations: { take: 3, select: { area: { select: { name: true } } } } },
    }),
    prisma.bike.findMany({ where: { ...publicBikeWhere, categoryId: b.category.id, id: { not: b.id } }, select: cardSelect, orderBy: ORDER, take: 3 }),
  ]);
  return {
    ...toCard(card),
    description,
    features,
    courses: courses.map((c) => ({ ...c, price: toNumber(c.price) })),
    trainers: trainers.map((t) => ({ id: t.id, slug: t.slug, userId: t.user.id, name: t.user.name, hasAvatar: !!t.user.avatarKey, headline: t.headline, rating: Math.round(t.ratingAvg * 10) / 10, ratingCount: t.ratingCount, teachingYears: t.teachingYears, areas: t.locations.map((l) => l.area.name) })),
    others: others.map(toCard),
  };
}

// ───────────────────────── Admin ─────────────────────────

export async function adminListBikes(f: { q?: string; status?: "AVAILABLE" | "MAINTENANCE" | "ARCHIVED"; categoryId?: string; deleted?: boolean; page: number; pageSize: number }) {
  const where: Prisma.BikeWhereInput = { deletedAt: f.deleted ? { not: null } : null };
  if (f.q) where.OR = (["name", "brand", "model"] as const).map((k) => ({ [k]: { contains: f.q, mode: "insensitive" } }));
  if (f.status) where.status = f.status;
  if (f.categoryId) where.categoryId = f.categoryId;
  const [items, total] = await Promise.all([
    prisma.bike.findMany({ where, select: { ...cardSelect, description: true, features: true, categoryId: true, deletedAt: true, _count: { select: { bookings: true } } }, orderBy: ORDER, skip: (f.page - 1) * f.pageSize, take: f.pageSize }),
    prisma.bike.count({ where }),
  ]);
  return { items: items.map(({ imageKey, updatedAt, ...b }) => ({ ...b, imageUrl: bikeImageUrl({ id: b.id, imageKey, updatedAt }) })), total, page: f.page, pageSize: f.pageSize };
}

type BikeInput = z.output<typeof bikeSchema>;

async function assertCategory(id: string) {
  if (!(await prisma.courseCategory.count({ where: { id } }))) throw notFound("Category not found.");
}

const active = (bikeId: string) => prisma.booking.count({ where: { bikeId, status: { in: ACTIVE_STATUSES } } });

const clean = (i: BikeInput) => ({ ...i, engine: i.engine || null, transmission: i.transmission || null, year: i.year ?? null });

export async function createBike(admin: SessionUser, input: BikeInput) {
  await assertCategory(input.categoryId);
  const base = slugify(input.name) || "bike";
  const slug = (await prisma.bike.count({ where: { slug: base } })) ? `${base}-${Date.now().toString(36)}` : base;
  const b = await prisma.bike.create({ data: { ...clean(input), slug } });
  await audit({ actorId: admin.id, action: "BIKE_CREATED", targetType: "Bike", targetId: b.id, metadata: { name: b.name } });
  return { id: b.id, slug: b.slug };
}

async function findBike(id: string) {
  const b = await prisma.bike.findFirst({ where: { id, deletedAt: null } });
  if (!b) throw notFound("Bike not found.");
  return b;
}

export async function updateBike(admin: SessionUser, id: string, input: BikeInput) {
  const b = await findBike(id);
  await assertCategory(input.categoryId);
  if (input.categoryId !== b.categoryId && (await active(id))) throw conflict("This bike has open bookings, so its category cannot change now.");
  await prisma.bike.update({ where: { id }, data: clean(input) });
  await audit({ actorId: admin.id, action: "BIKE_UPDATED", targetType: "Bike", targetId: id, metadata: { name: input.name, statusFrom: b.status, statusTo: input.status } });
  // Bookings that already use this bike are kept. The admin can give them another one.
  return { id, openBookings: input.status === "AVAILABLE" ? 0 : await active(id) };
}

/** Soft delete: past bookings keep showing the bike. */
export async function deleteBike(admin: SessionUser, id: string) {
  const b = await findBike(id);
  const open = await active(id);
  if (open) throw conflict(`This bike is used by ${open} open booking(s). Change their bike first.`);
  await prisma.bike.update({ where: { id }, data: { deletedAt: new Date() } });
  await audit({ actorId: admin.id, action: "BIKE_DELETED", targetType: "Bike", targetId: id, metadata: { name: b.name } });
}

export async function restoreBike(admin: SessionUser, id: string) {
  const r = await prisma.bike.updateMany({ where: { id, deletedAt: { not: null } }, data: { deletedAt: null } });
  if (!r.count) throw notFound("Deleted bike not found.");
  await audit({ actorId: admin.id, action: "BIKE_RESTORED", targetType: "Bike", targetId: id });
}

export async function setBikeImage(admin: SessionUser, id: string, file: ValidatedFile | null) {
  const b = await findBike(id);
  if (!file && !b.imageKey) throw notFound("This bike has no image.");
  const imageKey = file ? await saveFile("bike-images", file) : null;
  await prisma.bike.update({ where: { id }, data: { imageKey } });
  if (b.imageKey) await deleteStoredFile(b.imageKey);
  await audit({ actorId: admin.id, action: "BIKE_UPDATED", targetType: "Bike", targetId: id, metadata: { image: file ? "replaced" : "removed" } });
}

export async function getBikeImageKey(id: string) {
  if (!/^[a-z0-9]{10,40}$/i.test(id)) return null;
  return (await cached(`bike-image:${id}`, 120, ["Bike"], () => prisma.bike.findFirst({ where: { id, deletedAt: null }, select: { imageKey: true } })))?.imageKey;
}
