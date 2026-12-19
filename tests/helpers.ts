import { prisma } from "~/config/database";
import { redis, startRedis } from "~/config/redis";
import { hashPassword } from "~/shared/password";
import type { SessionUser } from "~/modules/auth/auth.model";
import type { Role } from "@prisma/client";
import { addDays, dayOfWeek, todayInDhaka } from "~/shared/time";

let n = 0;
const uid = () => `${Date.now().toString(36)}${(n++).toString(36)}`;

export async function resetDb() {
  if (!/test/.test(new URL(process.env.DATABASE_URL!).pathname)) throw new Error("Refusing to truncate a non-test database");
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations'`;
  await prisma.$executeRawUnsafe(`TRUNCATE ${tables.map((t) => `"${t.tablename}"`).join(", ")} RESTART IDENTITY CASCADE`);
  // Raw SQL bypasses cache invalidation.
  if (process.env.TEST_REDIS_URL) {
    startRedis();
    for (let i = 0; i < 40 && !redis(); i++) await new Promise((r) => setTimeout(r, 50));
    await redis()!.flushdb();
  }
}

export async function makeUser(role: Role = "USER", opts: { verified?: boolean; password?: string } = {}): Promise<SessionUser> {
  const id = uid();
  const u = await prisma.user.create({
    data: {
      name: `${role} ${id}`,
      email: `${role.toLowerCase()}-${id}@test.dev`,
      phone: `017${Math.floor(10_000_000 + Math.random() * 89_999_999)}`,
      passwordHash: await hashPassword(opts.password ?? "Passw0rd!"),
      role,
      emailVerified: opts.verified === false ? null : new Date(),
      profile: { create: {} },
    },
  });
  return { id: u.id, name: u.name, email: u.email, role: u.role };
}

export async function makeWorld() {
  const division = await prisma.division.create({ data: { name: `Dhaka ${uid()}`, slug: `dhaka-${uid()}` } });
  const district = await prisma.district.create({ data: { name: "Dhaka", slug: `dhaka-d-${uid()}`, divisionId: division.id } });
  const mirpur = await prisma.area.create({ data: { name: "Mirpur", slug: `mirpur-${uid()}`, districtId: district.id } });
  const uttara = await prisma.area.create({ data: { name: "Uttara", slug: `uttara-${uid()}`, districtId: district.id } });
  const category = await prisma.courseCategory.create({ data: { name: `Car ${uid()}`, slug: `car-${uid()}`, vehicleType: "CAR" } });
  const course = await prisma.course.create({
    data: { categoryId: category.id, title: "Basic Car Driving", slug: `basic-${uid()}`, summary: "Learn the basics", description: "Long description of the course", totalSessions: 4, sessionMinutes: 60, price: 4800, minPricePerSession: 1200, maxPricePerSession: 1200, highlights: [] },
  });
  return { division, district, mirpur, uttara, category, course };
}

/** A trainer working every day 09:00–12:00 in Mirpur, offering the course. */
export async function makeTrainer(world: Awaited<ReturnType<typeof makeWorld>>) {
  const user = await makeUser("TRAINER");
  const profile = await prisma.trainerProfile.create({
    data: {
      userId: user.id,
      slug: `t-${uid()}`,
      headline: "Trainer",
      bio: "Bio",
      drivingYears: 10,
      teachingYears: 5,
      licenseNumber: "DK-1",
      licenseCategory: "Light",
      licenseVerified: true,
      pricePerSession: 1000,
      locations: { create: { areaId: world.mirpur.id } },
      courses: { create: { courseId: world.course.id, pricePerSession: 1200 } },
      availability: { create: [0, 1, 2, 3, 4, 5, 6].map((d) => ({ dayOfWeek: d, startMinute: 540, endMinute: 720, slotMinutes: 60 })) },
    },
  });
  return { user, profile };
}

/** A date a few days ahead (always inside the booking horizon). */
export function futureDate(daysAhead = 3) {
  return addDays(todayInDhaka(), daysAhead);
}

export { dayOfWeek };
