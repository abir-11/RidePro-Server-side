import { beforeEach, describe, expect, it } from "vitest";
import { startSession } from "~/lib/auth";
import { prisma } from "~/lib/prisma";
import type { SessionUser } from "~/lib/session";
import { makeTrainer, makeUser, makeWorld, resetDb } from "./helpers";

// Route handlers derive identity from the signed session cookie; tests sign in as `current`.
let current: SessionUser | null = null;

const origin = "https://rideprod-client-side.vercel.app";
async function req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const cookie = current ? `rp_access=${(await startSession(current.id)).access}` : "";
  return new Request(`${origin}${url}`, {
    method,
    headers: { host: "localhost:4000", origin, "content-type": "application/json", ...(cookie ? { cookie } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
}
const ctx = <P>(params: P) => ({ params: Promise.resolve(params) });

beforeEach(async () => {
  await resetDb();
  current = null;
});

describe("authentication & role checks on APIs", () => {
  it("returns 401 without a session and 403 for the wrong role", async () => {
    const { GET } = await import("~/routes/admin/users/route");
    expect((await GET(await req("GET", "/api/admin/users"), ctx({}))).status).toBe(401);
    current = await makeUser("USER");
    expect((await GET(await req("GET", "/api/admin/users"), ctx({}))).status).toBe(403);
    current = await makeUser("TRAINER");
    expect((await GET(await req("GET", "/api/admin/users"), ctx({}))).status).toBe(403);
    current = await makeUser("ADMIN");
    const res = await GET(await req("GET", "/api/admin/users"), ctx({}));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(JSON.stringify(json)).not.toContain("passwordHash");
  });

  it("blocks trainer-only endpoints for students", async () => {
    const { GET } = await import("~/routes/availability/me/route");
    current = await makeUser("USER");
    expect((await GET(await req("GET", "/api/availability/me"), ctx({}))).status).toBe(403);
  });

  it("blocks cross-site state-changing requests (CSRF)", async () => {
    const { PATCH } = await import("~/routes/users/me/route");
    current = await makeUser("USER");
    const res = await PATCH(await req("PATCH", "/api/users/me", { name: "X" }, { origin: "https://evil.example" }), ctx({}));
    expect(res.status).toBe(403);
    const noOrigin = new Request(`${origin}/api/users/me`, { method: "PATCH", headers: { host: "localhost:4000" }, body: "{}" });
    expect((await PATCH(noOrigin, ctx({}))).status).toBe(403);
  });

  it("lets only admins take an announcement back, from everybody's notifications", async () => {
    const { DELETE } = await import("~/routes/admin/announcements/[id]/route");
    const admin = await makeUser("ADMIN"), student = await makeUser();
    const a = await prisma.announcement.create({ data: { title: "Holiday", body: "We are closed on Friday.", audience: "ALL", recipientCount: 1, authorId: admin.id } });
    await prisma.notification.createMany({ data: [a.title, "Another one"].map((title) => ({ userId: student.id, type: "ANNOUNCEMENT" as const, title, body: a.body })) });
    const call = async () => (await DELETE(await req("DELETE", `/api/admin/announcements/${a.id}`), ctx({ id: a.id }))).status;
    current = student;
    expect(await call()).toBe(403);
    expect(await prisma.announcement.count()).toBe(1);
    current = admin;
    expect(await call()).toBe(200);
    expect(await prisma.announcement.count()).toBe(0);
    expect((await prisma.notification.findMany()).map((n) => n.title)).toEqual(["Another one"]);
    expect(await call()).toBe(404);
  });

  it("users cannot change their own role through the profile API", async () => {
    const { PATCH } = await import("~/routes/users/me/route");
    const me = await makeUser("USER");
    current = me;
    const res = await PATCH(await req("PATCH", "/api/users/me", { name: "New Name", email: me.email, phone: "01799999999", role: "ADMIN" }), ctx({}));
    expect(res.status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: me.id } })).role).toBe("USER");
  });

  it("ignores client-supplied user ids when booking (IDOR)", async () => {
    const world = await makeWorld();
    await makeTrainer(world);
    const victim = await makeUser();
    const attacker = await makeUser();
    current = attacker;
    const { POST } = await import("~/routes/bookings/route");
    const { futureDate } = await import("./helpers");
    const res = await POST(await req("POST", "/api/bookings", { courseId: world.course.id, areaId: world.mirpur.id, date: futureDate(3), startMinute: 540, userId: victim.id }), ctx({}));
    expect(res.status).toBe(201);
    const b = await prisma.booking.findFirstOrThrow();
    expect(b.userId).toBe(attacker.id);
  });

  it("hides other users' bookings and notifications", async () => {
    const world = await makeWorld();
    await makeTrainer(world);
    const owner = await makeUser();
    const { createBooking } = await import("~/services/bookings");
    const { futureDate } = await import("./helpers");
    const b = await createBooking(owner, { courseId: world.course.id, areaId: world.mirpur.id, date: futureDate(3), startMinute: 540 });
    current = await makeUser();
    const { GET } = await import("~/routes/bookings/[id]/route");
    expect((await GET(await req("GET", `/api/bookings/${b.id}`), ctx({ id: b.id }))).status).toBe(404);

    const n = await prisma.notification.findFirstOrThrow({ where: { userId: owner.id } });
    const { POST } = await import("~/routes/notifications/read/route");
    await POST(await req("POST", "/api/notifications/read", { ids: [n.id] }), ctx({}));
    expect((await prisma.notification.findUniqueOrThrow({ where: { id: n.id } })).readAt).toBeNull();
  });

  it("returns safe validation errors without stack traces", async () => {
    current = await makeUser("USER");
    const { POST } = await import("~/routes/bookings/route");
    const res = await POST(await req("POST", "/api/bookings", { courseId: "x" }), ctx({}));
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(JSON.stringify(json)).not.toMatch(/at .*\.ts:\d+/);
  });
});

describe("admin management APIs", () => {
  it("suspends and reactivates users with an audit trail; admins cannot suspend themselves", async () => {
    const admin = await makeUser("ADMIN");
    const user = await makeUser();
    current = admin;
    const { PATCH } = await import("~/routes/admin/users/[id]/route");
    expect((await PATCH(await req("PATCH", `/api/admin/users/${user.id}`, { status: "SUSPENDED", reason: "Abuse" }), ctx({ id: user.id }))).status).toBe(200);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).status).toBe("SUSPENDED");
    expect(await prisma.auditLog.count({ where: { action: "USER_SUSPENDED", targetId: user.id, actorId: admin.id } })).toBe(1);
    expect((await PATCH(await req("PATCH", `/api/admin/users/${admin.id}`, { status: "SUSPENDED" }), ctx({ id: admin.id }))).status).toBe(400);
    await PATCH(await req("PATCH", `/api/admin/users/${user.id}`, { status: "ACTIVE" }), ctx({ id: user.id }));
    expect(await prisma.auditLog.count({ where: { action: "USER_ACTIVATED" } })).toBe(1);
  });

  it("suspending a trainer hides them from search", async () => {
    const world = await makeWorld();
    const t = await makeTrainer(world);
    current = await makeUser("ADMIN");
    const { searchTrainers } = await import("~/services/trainers");
    const q = { areaId: world.mirpur.id, sort: "rating" as const, page: 1, pageSize: 12 };
    expect((await searchTrainers(q)).total).toBe(1);
    const { PATCH } = await import("~/routes/admin/trainers/[id]/route");
    await PATCH(await req("PATCH", `/api/admin/trainers/${t.profile.id}`, { isSuspended: true }), ctx({ id: t.profile.id }));
    expect((await searchTrainers(q)).total).toBe(0);
  });

  it("creates, updates and archives courses", async () => {
    const world = await makeWorld();
    current = await makeUser("ADMIN");
    const { POST } = await import("~/routes/admin/courses/route");
    const payload = { categoryId: world.category.id, title: "Night Driving", summary: "Drive safely after dark", description: "A course about night driving in the city.", level: "ADVANCED", totalSessions: 3, sessionMinutes: 60, price: 3000, highlights: ["Night practice"], status: "ACTIVE" };
    const res = await POST(await req("POST", "/api/admin/courses", payload), ctx({}));
    expect(res.status).toBe(201);
    const c = (await res.json()).data;
    const { PATCH, DELETE } = await import("~/routes/admin/courses/[id]/route");
    expect((await PATCH(await req("PATCH", `/api/admin/courses/${c.id}`, { ...payload, price: 3500 }), ctx({ id: c.id }))).status).toBe(200);
    expect((await DELETE(await req("DELETE", `/api/admin/courses/${c.id}`), ctx({ id: c.id }))).status).toBe(200);
    const row = await prisma.course.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.deletedAt).not.toBeNull();
    expect(Number(row.price)).toBe(3500);
    expect(await prisma.auditLog.count({ where: { action: { in: ["COURSE_CREATED", "COURSE_UPDATED", "COURSE_ARCHIVED"] } } })).toBe(3);
  });

  it("admin can intervene on any booking; it is audited", async () => {
    const world = await makeWorld();
    await makeTrainer(world);
    const s = await makeUser();
    const admin = await makeUser("ADMIN");
    const { createBooking, cancelBooking } = await import("~/services/bookings");
    const { futureDate } = await import("./helpers");
    const b = await createBooking(s, { courseId: world.course.id, areaId: world.mirpur.id, date: futureDate(3), startMinute: 600 });
    await cancelBooking(admin, b.id, "Trainer reported emergency");
    expect(await prisma.auditLog.count({ where: { action: "BOOKING_INTERVENTION", targetId: b.id } })).toBe(1);
    expect(await prisma.notification.count({ where: { userId: s.id, type: "BOOKING_CANCELLED" } })).toBe(1);
  });

  it("finds trainers by area and course (location-based discovery)", async () => {
    const world = await makeWorld();
    await makeTrainer(world);
    const { searchTrainers } = await import("~/services/trainers");
    expect((await searchTrainers({ areaId: world.mirpur.id, courseId: world.course.id, sort: "rating", page: 1, pageSize: 12 })).total).toBe(1);
    expect((await searchTrainers({ areaId: world.uttara.id, sort: "rating", page: 1, pageSize: 12 })).total).toBe(0);
    expect((await searchTrainers({ districtId: world.district.id, sort: "rating", page: 1, pageSize: 12 })).total).toBe(1);
  });
});

describe("admin dashboard additions", () => {
  it("only admins can mark contact messages handled, and it is audited", async () => {
    const { PATCH } = await import("~/routes/admin/contact-messages/[id]/route");
    const m = await prisma.contactMessage.create({ data: { name: "Visitor", email: "v@example.com", subject: "Hello", message: "A question about lessons" } });
    current = await makeUser("TRAINER");
    expect((await PATCH(await req("PATCH", `/api/admin/contact-messages/${m.id}`, { handled: true }), ctx({ id: m.id }))).status).toBe(403);
    current = await makeUser("ADMIN");
    expect((await PATCH(await req("PATCH", `/api/admin/contact-messages/${m.id}`, { handled: true }), ctx({ id: m.id }))).status).toBe(200);
    expect((await prisma.contactMessage.findUniqueOrThrow({ where: { id: m.id } })).handledAt).not.toBeNull();
    expect(await prisma.auditLog.count({ where: { action: "CONTACT_MESSAGE_HANDLED", targetId: m.id } })).toBe(1);
  });

  it("admin reports aggregate real bookings in the date range", async () => {
    const { adminReports } = await import("~/services/analytics");
    const { createBooking, cancelBooking } = await import("~/services/bookings");
    const { futureDate } = await import("./helpers");
    const w = await makeWorld();
    await makeTrainer(w);
    const student = await makeUser("USER");
    const range = [new Date(Date.now() - 86400_000), new Date(Date.now() + 30 * 86400_000)] as const;
    expect((await adminReports(...range)).totals.bookings).toBe(0);
    await createBooking(student, { courseId: w.course.id, areaId: w.mirpur.id, date: futureDate(3), startMinute: 540 });
    const b2 = await createBooking(student, { courseId: w.course.id, areaId: w.mirpur.id, date: futureDate(4), startMinute: 540 });
    await cancelBooking(student, b2.id, "Plans changed");
    const r = await adminReports(...range);
    expect(r.totals.bookings).toBe(2);
    expect(r.totals.cancellationRate).toBe(50);
    expect(r.byArea[0]).toEqual({ name: "Mirpur", count: 2 });
  });

  it("the browser slot preview uses the same generator as the server", async () => {
    const lib = await import("~/lib/slots");
    const svc = await import("~/services/availability");
    expect(svc.generateSlots).toBe(lib.generateSlots);
  });
});
