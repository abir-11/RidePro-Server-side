import type { z } from "zod";
import { prisma } from "~/config/database";
import { env } from "~/config/env";
import type { SessionUser } from "~/modules/auth/auth.model";
import { getPublicBikes } from "~/modules/bike/bike.service";
import { getCourseCatalog } from "~/modules/course/course.service";
import { kickEmails, queueEventMail } from "~/modules/email/email.service";
import { getLocationTree } from "~/modules/location/location.service";
import { notifyAdmins } from "~/modules/notification/notification.service";
import { readSetting, writeSetting } from "~/modules/settings/settings.service";
import { publicTrainerWhere, searchTrainers } from "~/modules/trainer/trainer.service";
import { audit } from "~/shared/audit";
import { cached } from "~/shared/cache";
import { notFound } from "~/shared/errors";
import type { contactSchema, SiteContent } from "./site.validation";

export const DEFAULT_CONTENT: SiteContent = {
  hero: {
    title: "Learn to ride with a trainer you can trust.",
    text: "Motorcycle, scooter, cycle and car training across Bangladesh. Choose a bike, a place and a time. Pick your trainer, or let us match you with one.",
  },
  contact: { phone: "+880 1700-000000", email: "", address: "Mirpur 10, Dhaka 1216, Bangladesh", hours: "Saturday to Thursday, 9 AM to 7 PM", support: "For a question about a booking, include your booking ID so we can find it quickly." },
  trainerCta: { title: "Teach with RidePro", text: "Experienced and licensed? Apply to become a trainer. We check every application and bring you students in your area." },
  faqs: [
    { group: "Booking", q: "How do I book training?", a: "Create an account or log in, choose a bike and a course, your training area, and an open date and time, then send the request. You get a booking ID immediately, and our team confirms your trainer and your booking." },
    { group: "Booking", q: "Can I choose my own trainer?", a: "Yes. While booking you can ask for a trainer who is free at your time, or let RidePro choose one for you. Our team makes the final assignment and tells you if your first choice is not available." },
    { group: "Payments", q: "How do I pay?", a: "Open the booking in your dashboard and pay the course price with bKash, using our QR code or number. Enter the transaction ID and we will check it and let you know when it is verified." },
    { group: "Learning", q: "Can I join without any experience?", a: "Yes. Most courses start from zero. Choose a beginner course and your trainer will start with balance and basic controls in a quiet area before moving to real roads." },
    { group: "Learning", q: "Do I need my own bike, cycle or car?", a: "Choose one of our training bikes while booking. If no bike is listed for your course, ask us on WhatsApp whether you can use a training vehicle or your own." },
    { group: "Learning", q: "How are the other sessions planned?", a: "Your booking fixes the first session. After each one, your trainer records your progress and plans the next session with you until the course is complete." },
    { group: "Booking", q: "Can I cancel or change the time?", a: "You can cancel a request while it is waiting, and a confirmed booking up to the cancellation time shown on your booking page. To change a time, message us on WhatsApp with your booking ID." },
    { group: "Safety", q: "Are trainers verified?", a: "Yes. Every trainer applies with identity documents and a driving licence, and our team checks each document before they can be assigned to a student." },
    { group: "Safety", q: "Where does training take place?", a: "In or near the area you choose when booking. Once a trainer is assigned you can message them from your dashboard to agree on the exact meeting point." },
    { group: "Trainers", q: "How do I become a RidePro trainer?", a: "Create an account or log in, open Become a trainer, fill in your details and upload your documents. We review applications within 2 to 3 working days and notify you." },
  ],
};

export const getContent = () => cached("site-content", env.cacheTtl, ["PlatformSetting"], () => readSetting("content", DEFAULT_CONTENT));

export const saveContent = (c: SiteContent) => writeSetting("content", c);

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

export async function updateContent(admin: SessionUser, input: SiteContent) {
  await saveContent(input);
  await audit({ actorId: admin.id, action: "CONTENT_UPDATED", targetType: "PlatformSetting", targetId: "content" });
}

// ───────────────────────── Contact form ─────────────────────────

export async function receiveContactMessage(input: z.output<typeof contactSchema>) {
  const msg = await prisma.$transaction(async (tx) => {
    const msg = await tx.contactMessage.create({ data: { ...input, phone: input.phone || null } });
    await notifyAdmins({ type: "CONTACT_MESSAGE", title: "New contact message", body: `${input.name}: ${input.subject}`, link: "/dashboard/admin/contact-messages" }, tx);
    // The message text is not repeated: anyone can type a stranger's address into this form.
    const content = { title: "Thanks for writing to RidePro", lines: ["We received your message and will answer within one working day.", "If you did not contact us, you can ignore this email."], cta: { label: "Visit RidePro", url: env.appUrl } };
    await queueEventMail({ key: `contact:${msg.id}`, event: "contact.received", to: input.email, subject: "We received your message", content }, tx);
    return msg;
  });
  await kickEmails();
  return { id: msg.id };
}

/** Marks a contact-form message as handled, or opens it again. */
export async function setContactHandled(admin: SessionUser, id: string, handled: boolean, ip: string) {
  const r = await prisma.contactMessage.updateMany({ where: { id }, data: { handledAt: handled ? new Date() : null } });
  if (r.count === 0) throw notFound("Message not found.");
  await audit({ actorId: admin.id, action: "CONTACT_MESSAGE_HANDLED", targetType: "ContactMessage", targetId: id, metadata: { handled }, ipAddress: ip });
}

export async function deleteContactMessage(admin: SessionUser, id: string, ip: string) {
  const r = await prisma.contactMessage.deleteMany({ where: { id } });
  if (r.count === 0) throw notFound("Message not found.");
  await audit({ actorId: admin.id, action: "CONTACT_MESSAGE_DELETED", targetType: "ContactMessage", targetId: id, ipAddress: ip });
}
