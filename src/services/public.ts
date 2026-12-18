import { prisma } from "~/lib/prisma";
import { cached } from "~/lib/cache";
import { env } from "~/lib/env";
import { toNumber } from "~/lib/utils";
import { getPublicBikes } from "./bikes";
import { getContent } from "./content";
import { publicTrainerWhere, searchTrainers } from "./trainers";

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

/** Course images are served by a public endpoint; the storage key itself never leaves the server. */
export const courseImageUrl = (c: { id: string; imageKey: string | null; updatedAt: Date }) => (c.imageKey ? `/api/courses/${c.id}/image?v=${c.updatedAt.getTime()}` : null);

export const getCourseCatalog = () => cached("catalog", env.cacheTtl, ["CourseCategory", "Course"], loadCourseCatalog);

async function loadCourseCatalog() {
  const categories = await prisma.courseCategory.findMany({
    where: { status: "ACTIVE" },
    orderBy: { sortOrder: "asc" },
    select: {
      id: true,
      name: true,
      slug: true,
      vehicleType: true,
      description: true,
      courses: {
        where: { status: "ACTIVE", deletedAt: null },
        orderBy: [{ isFeatured: "desc" }, { sortOrder: "asc" }, { price: "asc" }, { title: "asc" }],
        select: { id: true, title: true, slug: true, summary: true, description: true, level: true, totalSessions: true, sessionMinutes: true, price: true, isFeatured: true, sortOrder: true, imageKey: true, updatedAt: true, highlights: true },
      },
    },
  });
  return categories.map((c) => ({ ...c, courses: c.courses.map(({ imageKey, updatedAt, ...co }) => ({ ...co, price: toNumber(co.price), imageUrl: courseImageUrl({ id: co.id, imageKey, updatedAt }) })) }));
}
export type CourseCatalog = Awaited<ReturnType<typeof getCourseCatalog>>;

export const getPlatformStats = () => cached("stats", 120, ["Booking", "Review", "TrainerProfile", "TrainerLocation", "User"], loadPlatformStats);

async function loadPlatformStats() {
  const [students, trainers, ratingAgg, completed, cancelled, areas] = await Promise.all([
    prisma.user.count({ where: { bookings: { some: { status: "COMPLETED" } } } }),
    prisma.trainerProfile.count({ where: { ...publicTrainerWhere, licenseVerified: true } }),
    prisma.review.aggregate({ where: { status: "VISIBLE" }, _avg: { rating: true }, _count: true }),
    prisma.booking.count({ where: { status: "COMPLETED" } }),
    prisma.booking.count({ where: { status: "CANCELLED" } }),
    prisma.area.count({ where: { trainerLocations: { some: {} } } }),
  ]);
  return {
    students,
    trainers,
    rating: Math.round((ratingAgg._avg.rating ?? 0) * 10) / 10,
    reviews: ratingAgg._count,
    completed,
    successRate: completed + cancelled ? Math.round((completed / (completed + cancelled)) * 100) : 100,
    areas,
  };
}

export const getHomeData = () =>
  cached("home", 120, ["CourseCategory", "Course", "Bike", "PlatformSetting", "Division", "District", "Area", "Booking", "Review", "TrainerProfile", "TrainerLocation", "TrainerCourse", "User"], loadHomeData);

async function loadHomeData() {
  const [stats, catalog, popular, reviews, divisions, locations, bikes, content] = await Promise.all([
    getPlatformStats(),
    getCourseCatalog(),
    searchTrainers({ sort: "rating", page: 1, pageSize: 6 }),
    prisma.review.findMany({
      where: { status: "VISIBLE", rating: { gte: 4 } },
      orderBy: [{ rating: "desc" }, { createdAt: "desc" }],
      take: 6,
      select: { id: true, rating: true, comment: true, user: { select: { name: true } }, booking: { select: { course: { select: { title: true } } } }, trainer: { select: { user: { select: { name: true } } } } },
    }),
    prisma.division.findMany({
      where: { isActive: true },
      orderBy: { name: "asc" },
      select: { id: true, name: true, districts: { select: { areas: { select: { _count: { select: { trainerLocations: { where: { trainer: publicTrainerWhere } } } } } } } } },
    }),
    getLocationTree(),
    getPublicBikes(),
    getContent(),
  ]);
  const divisionStats = divisions
    .map((d) => ({ id: d.id, name: d.name, trainers: d.districts.flatMap((x) => x.areas).reduce((s, a) => s + a._count.trainerLocations, 0), areas: d.districts.flatMap((x) => x.areas).length }))
    .sort((a, b) => b.trainers - a.trainers);
  const courses = catalog.flatMap((c) => c.courses.map((co) => ({ ...co, category: c.name, vehicleType: c.vehicleType }))).sort((a, b) => Number(b.isFeatured) - Number(a.isFeatured) || a.sortOrder - b.sortOrder || a.price - b.price);
  return { stats, catalog, courses, popular: popular.items, reviews, divisionStats, locations, bikes, content };
}
