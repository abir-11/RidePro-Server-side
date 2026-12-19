import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startFakes } from "./fakes";
import { futureDate, makeTrainer, makeUser, makeWorld, resetDb } from "./helpers";
import { prisma } from "~/config/database";
import type { SessionUser } from "~/modules/auth/auth.model";
import type { bikeSchema } from "~/modules/bike/bike.validation";
import type { z } from "zod";
import { getCourseSlots, getCourseTrainers } from "~/modules/availability/availability.service";
import { assignTrainer, cancelBooking, changeBike, completeSession, confirmBooking, createBooking, getAssignmentView, scheduleSession, unassignTrainer } from "~/modules/train/train.service";
import { createBike, deleteBike, getPublicBike, getPublicBikes, restoreBike, updateBike } from "~/modules/bike/bike.service";
import { adminListConversations, adminReadConversation, getConversation, listConversations, openConversation, removeMessage, sendMessage, setConversationClosed, unreadMessages } from "~/modules/chat/chat.service";
import { closeAccount, createStudent, createTrainer, editTrainer, restoreAccount, setModerator } from "~/modules/admin/admin.service";
import { activateTrainer, checkActivationToken, requestPasswordReset, resetPassword } from "~/modules/auth/auth.service";
import { addDocument, decideApplication, resendActivation, reviewDocument, saveApplication, submitApplication } from "~/modules/application/application.service";
import { DEFAULT_APPLICATION_SETTINGS, saveApplicationSettings } from "~/modules/settings/settings.service";
import { dispatchEmails, queueEventMail, retryEmail } from "~/modules/email/email.service";
import { deleteNotifications, notify } from "~/modules/notification/notification.service";
import { exportCsv } from "~/modules/admin/export.service";
import { getHomeData } from "~/modules/site/site.service";
import { copyStoredFile, deleteStoredFile, readStoredFile, saveFile, validateUpload } from "~/shared/storage";

let fakes: Awaited<ReturnType<typeof startFakes>>;
beforeAll(async () => void (fakes = await startFakes()));
afterAll(() => fakes.stop());
beforeEach(async () => {
  await resetDb();
  fakes.mails.length = 0;
  fakes.state.mailDown = false;
});

type World = Awaited<ReturnType<typeof makeWorld>>;
const bikeInput = (w: World, extra: Partial<z.output<typeof bikeSchema>> = {}): z.output<typeof bikeSchema> => ({ categoryId: w.category.id, name: "Yamaha FZ-S", brand: "Yamaha", model: "FZ-S", year: 2023, engine: "149 cc", summary: "Stable and easy to handle", description: "A dependable bike for training on city roads.", features: ["ABS"], status: "AVAILABLE", isFeatured: false, sortOrder: 0, ...extra });

async function setup() {
  const world = await makeWorld();
  const admin = await makeUser("ADMIN");
  const a = await makeTrainer(world), b = await makeTrainer(world);
  const student = await makeUser();
  const bike = await createBike(admin, bikeInput(world));
  const date = futureDate();
  const book = (who: SessionUser, x: { trainerId?: string; bikeId?: string; startMinute?: number } = {}) => createBooking(who, { courseId: world.course.id, areaId: world.mirpur.id, date, startMinute: 540, ...x });
  return { world, admin, a, b, student, bike, date, book };
}

describe("bikes", () => {
  it("shows the same database records everywhere and hides archived and deleted ones", async () => {
    const { world, admin, bike } = await setup();
    const hidden = await createBike(admin, bikeInput(world, { name: "Old bike", status: "ARCHIVED" }));
    expect((await getPublicBikes()).map((b) => b.id)).toEqual([bike.id]);
    expect((await getHomeData()).bikes.map((b) => b.id)).toEqual([bike.id]);
    const page = await getPublicBike(bike.slug);
    expect(page).toMatchObject({ name: "Yamaha FZ-S", available: true, courses: [{ id: world.course.id }] });
    expect(page.trainers).toHaveLength(2);
    await expect(getPublicBike(hidden.slug)).rejects.toThrow(/not found/);
    await updateBike(admin, bike.id, bikeInput(world, { name: "Renamed", status: "MAINTENANCE" }));
    expect((await getPublicBikes())[0]).toMatchObject({ name: "Renamed", available: false });
  });

  it("never double books a bike, also when two requests race", async () => {
    const { admin, student, bike, book, world } = await setup();
    const other = await makeUser();
    const r = await Promise.allSettled([book(student, { bikeId: bike.id }), book(other, { bikeId: bike.id })]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.booking.count()).toBe(1);
    await expect(prisma.$transaction(async (tx) => {
      const b = await tx.booking.findFirstOrThrow();
      await tx.booking.create({ data: { code: "RP-X", userId: admin.id, courseId: b.courseId, areaId: b.areaId, bikeId: b.bikeId, startAt: b.startAt, endAt: b.endAt, price: 1 } });
    })).rejects.toThrow(/booking_bike_no_overlap/);
    await expect(deleteBike(admin, bike.id)).rejects.toThrow(/open booking/);
    const slots = await getCourseSlots(world.course.id, world.mirpur.id, futureDate(), prisma, new Date(), { bikeId: bike.id });
    expect(slots.map((s) => s.available)).toEqual([false, true, true]);
  });

  it("refuses bikes that are out of service or belong to another category, and can be restored", async () => {
    const { world, admin, student, bike, book } = await setup();
    const category = await prisma.courseCategory.create({ data: { name: "Cycles", slug: "cycles", vehicleType: "BICYCLE" } });
    const cycle = await createBike(admin, bikeInput(world, { name: "Cycle", categoryId: category.id }));
    await expect(book(student, { bikeId: cycle.id })).rejects.toThrow(/not used for/);
    await updateBike(admin, bike.id, bikeInput(world, { status: "MAINTENANCE" }));
    await expect(book(student, { bikeId: bike.id })).rejects.toThrow(/not available/);
    await deleteBike(admin, bike.id);
    await restoreBike(admin, bike.id);
    expect((await getPublicBikes()).some((b) => b.id === bike.id)).toBe(true);
  });

  it("an admin can change the bike of a booking, and a bike in repair blocks confirmation", async () => {
    const { world, admin, a, student, bike, book } = await setup();
    const spare = await createBike(admin, bikeInput(world, { name: "Spare" }));
    const b = await book(student, { bikeId: bike.id });
    await assignTrainer(admin, b.id, { trainerId: a.profile.id });
    await updateBike(admin, bike.id, bikeInput(world, { status: "MAINTENANCE" }));
    await expect(confirmBooking(admin, b.id)).rejects.toThrow(/out of service/);
    await expect(changeBike(student, b.id, spare.id)).rejects.toThrow();
    await changeBike(admin, b.id, spare.id);
    await confirmBooking(admin, b.id);
    expect((await getAssignmentView(b.id)).booking).toMatchObject({ status: "CONFIRMED", bike: { name: "Spare" } });
  });
});

describe("asking for a trainer", () => {
  it("keeps the booking pending with the wish, and only an admin assigns", async () => {
    const { world, admin, a, b, student, date, book } = await setup();
    expect((await getCourseTrainers(world.course.id, world.mirpur.id)).map((t) => t.id).sort()).toEqual([a.profile.id, b.profile.id].sort());
    const made = await book(student, { trainerId: b.profile.id });
    expect(made).toMatchObject({ status: "PENDING", trainer: null, preferredTrainer: { id: b.profile.id } });
    const view = await getAssignmentView(made.id);
    expect(view.trainers[0]).toMatchObject({ id: b.profile.id, requested: true });
    // The requested trainer's time is held for this request, the other trainer stays free.
    const slot = async (trainerId?: string) => (await getCourseSlots(world.course.id, world.mirpur.id, date, prisma, new Date(), { trainerId }))[0]!.available;
    expect([await slot(b.profile.id), await slot(a.profile.id), await slot()]).toEqual([false, true, true]);
    await expect(book(await makeUser(), { trainerId: b.profile.id })).rejects.toThrow(/just taken/);
    await assignTrainer(admin, made.id, { trainerId: a.profile.id }); // the admin decides
    expect((await getAssignmentView(made.id)).booking.trainer?.id).toBe(a.profile.id);
  });

  it("refuses a trainer who does not work there or then", async () => {
    const { world, b, student, book } = await setup();
    await prisma.trainerLocation.deleteMany({ where: { trainerId: b.profile.id } });
    await expect(book(student, { trainerId: b.profile.id })).rejects.toThrow(/does not offer/);
    expect((await getCourseTrainers(world.course.id, world.mirpur.id)).some((t) => t.id === b.profile.id)).toBe(false);
  });
});

describe("student and trainer chat", () => {
  async function chat() {
    const s = await setup();
    const booking = await s.book(s.student);
    await expect(openConversation(s.student, booking.id)).rejects.toThrow(/once a trainer/);
    await assignTrainer(s.admin, booking.id, { trainerId: s.a.profile.id });
    const { id } = await openConversation(s.student, booking.id);
    return { ...s, booking, id };
  }

  it("delivers messages, counts unread ones and marks them read", async () => {
    const { student, a, id } = await chat();
    await sendMessage(student, id, "Hello, where do we meet?");
    await sendMessage(student, id, "Is the park fine?");
    expect(await unreadMessages(a.user)).toBe(2);
    expect(await prisma.notification.count({ where: { userId: a.user.id, type: "MESSAGE" } })).toBe(1);
    expect((await listConversations(a.user))[0]).toMatchObject({ id, unread: 2, other: { name: student.name }, last: { text: "Is the park fine?", mine: false } });
    const opened = await getConversation(a.user, id);
    expect(opened.messages.map((m) => m.body)).toEqual(["Hello, where do we meet?", "Is the park fine?"]);
    expect(await unreadMessages(a.user)).toBe(0);
    expect((await getConversation(student, id)).messages.every((m) => m.readAt)).toBe(true);
    await sendMessage(a.user, id, "Yes");
    expect(await unreadMessages(student)).toBe(1);
  });

  it("is closed to everyone else, including the previous trainer and admins without permission", async () => {
    const { student, admin, a, b, booking, id } = await chat();
    await sendMessage(student, id, "Private");
    for (const stranger of [await makeUser(), b.user]) {
      await expect(getConversation(stranger, id)).rejects.toThrow(/not found/);
      await expect(sendMessage(stranger, id, "hi")).rejects.toThrow(/not found/);
      await expect(openConversation(stranger, booking.id)).rejects.toThrow(/not found/);
    }
    await expect(getConversation(admin, id)).rejects.toThrow();
    await expect(adminReadConversation(admin, id)).rejects.toThrow(/moderation permission/);
    expect(JSON.stringify(await adminListConversations(admin, { page: 1, pageSize: 20 }))).not.toContain("Private");

    await assignTrainer(admin, booking.id, { trainerId: b.profile.id });
    await expect(getConversation(a.user, id)).rejects.toThrow(/not found/);
    expect((await listConversations(b.user)).map((c) => c.last)).toEqual([null]); // a fresh conversation
    await expect(sendMessage(student, id, "hi")).rejects.toThrow(/no longer assigned/);
  });

  it("stops after a cancellation", async () => {
    const { student, admin, booking, id } = await chat();
    await cancelBooking(admin, booking.id, "Rain all day");
    await expect(sendMessage(student, id, "hi")).rejects.toThrow(/closed/);
    expect((await getConversation(student, id)).conversation.closedReason).toMatch(/closed/);
  });

  it("lets a permitted admin moderate, with an audit trail", async () => {
    const { student, admin, id } = await chat();
    const m = await sendMessage(student, id, "Rude words");
    await setModerator(admin, admin.id, true); // allowed: the only administrator
    const second = await makeUser("ADMIN");
    await expect(setModerator(second, second.id, true)).rejects.toThrow(/Another administrator/);
    expect((await adminReadConversation(admin, id)).messages[0]).toMatchObject({ body: "Rude words", from: "student" });
    expect(await prisma.auditLog.count({ where: { action: "CONVERSATION_VIEWED", targetId: id } })).toBe(1);
    await removeMessage(admin, m.id);
    expect((await getConversation(student, id)).messages[0]).toMatchObject({ body: "", removed: true });
    await setConversationClosed(admin, id, true);
    await expect(sendMessage(student, id, "hi")).rejects.toThrow(/closed this conversation/);
  });
});

describe("event emails", () => {
  const subjects = (to: string) => fakes.mails.filter((m) => m.to === to).map((m) => m.subject.replace(/ \(.*/, ""));

  it("tells the student and the trainer about every step once", async () => {
    const { admin, a, b, student, date, book, bike } = await setup();
    const x = await book(student, { bikeId: bike.id });
    await assignTrainer(admin, x.id, { trainerId: a.profile.id });
    await assignTrainer(admin, x.id, { trainerId: b.profile.id });
    await confirmBooking(admin, x.id);
    await scheduleSession(admin, x.id, { date, startMinute: 600 });
    await dispatchEmails(50);
    await dispatchEmails(50);
    expect(subjects(student.email).sort()).toEqual(["A trainer is assigned to your booking", "A trainer is assigned to your booking", "We received your booking request", "Your Train Pass is approved", "Your session has a new time"]);
    expect(subjects(a.user.email).sort()).toEqual(["A booking was removed from your schedule", "You have a new booking"]);
    expect(subjects(b.user.email).sort()).toEqual(["A session has a new time", "Booking confirmed", "You have a new booking"]);
    const pass = fakes.mails.find((m) => m.to === student.email && m.subject.startsWith("Your Train Pass is approved"))!;
    const passId = x.code.replace("RP-", "TP-");
    for (const t of [passId, x.code, student.name, "Mirpur", "Yamaha FZ-S", b.user.name, "Approved", "/dashboard/user/bookings"]) expect(pass.html).toContain(t);
    // The approval is the first email with a pass, and a new time sends a replacement.
    expect(fakes.mails.filter((m) => m.to === student.email && m.html.includes(passId)).map((m) => m.subject.replace(/ \(.*/, ""))).toEqual(["Your Train Pass is approved", "Your session has a new time"]);
    expect(fakes.mails.find((m) => m.subject.startsWith("Your session has a new time"))!.html).toContain("It replaces the one we sent before");
    await cancelBooking(admin, x.id, "Trainer is ill");
    await dispatchEmails(50);
    expect(subjects(student.email)).toContain("Your booking was cancelled");
    expect(fakes.mails.at(-1)!.text + fakes.mails.at(-2)!.text).toContain(`Your Train Pass ${passId} is no longer valid.`);
  });

  it("covers completion and unassignment, and respects the email setting", async () => {
    const { admin, a, student, book } = await setup();
    await prisma.userProfile.update({ where: { userId: a.user.id }, data: { emailNotifications: false } });
    const x = await book(student);
    await assignTrainer(admin, x.id, { trainerId: a.profile.id });
    await unassignTrainer(admin, x.id);
    await assignTrainer(admin, x.id, { trainerId: a.profile.id, confirm: true });
    const past = new Date(Date.now() - 3600_000);
    await prisma.booking.update({ where: { id: x.id }, data: { startAt: past, endAt: new Date(), sessionsTotal: 1 } });
    await completeSession(a.user, x.id, {});
    await dispatchEmails(50);
    expect(subjects(a.user.email)).toEqual([]);
    expect(subjects(student.email)).toEqual(expect.arrayContaining(["We are finding you another trainer", "Your Train Pass is approved", "You completed your course"]));
  });

  it("sends the Train Pass even when booking emails are switched off", async () => {
    const { admin, a, student, book } = await setup();
    await prisma.userProfile.update({ where: { userId: student.id }, data: { emailNotifications: false } });
    const x = await book(student);
    await assignTrainer(admin, x.id, { trainerId: a.profile.id });
    await confirmBooking(admin, x.id);
    await dispatchEmails(50);
    expect(subjects(student.email)).toEqual(["Your Train Pass is approved"]);
  });

  it("survives an outage, retries later and never sends twice", async () => {
    const mail = { key: "k1", event: "test", to: "a@b.test", subject: "Hi", content: { title: "T", lines: ["<b>x</b>"] } };
    await queueEventMail(mail);
    await queueEventMail(mail);
    expect(await prisma.emailDelivery.count()).toBe(1);
    expect((await prisma.emailDelivery.findFirstOrThrow()).sealed).not.toContain("<b>");
    fakes.state.mailDown = true;
    await dispatchEmails();
    const row = await prisma.emailDelivery.findFirstOrThrow();
    expect(row).toMatchObject({ status: "PENDING", attempts: 1 });
    expect(row.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());
    fakes.state.mailDown = false;
    await prisma.emailDelivery.updateMany({ data: { nextAttemptAt: new Date() } });
    await Promise.all([dispatchEmails(), dispatchEmails(), dispatchEmails()]);
    expect(fakes.mails).toHaveLength(1);
    expect(fakes.mails[0]!.html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(await prisma.emailDelivery.findFirstOrThrow()).toMatchObject({ status: "SENT", sealed: null });
    await expect(retryEmail(row.id)).rejects.toThrow();
  });
});

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const file = (kind: "document" | "image" = "document") => validateUpload(new File([png], "a.png", { type: "image/png" }), kind);

describe("trainer applications", () => {
  const form = (w: World, email: string, extra = {}) => ({
    fullName: "Karim Trainer", email, phone: "01912345678", dateOfBirth: "1985-01-01", gender: "MALE" as const, address: "House 1, Mirpur", divisionId: w.division.id, districtId: w.district.id, areaId: w.mirpur.id,
    drivingYears: 10, teachingYears: 4, licenseNumber: "DK-12345", licenseCategory: "Motorcycle" as const, specializations: ["Motorbike Training" as const], preferredAreaIds: [w.mirpur.id], workingDays: [0, 1],
    bio: "Experienced and patient instructor who has been teaching new riders for four years.", previousExperience: "Two years at a riding school", qualifications: "BRTA instructor course", ...extra,
  });

  async function approved() {
    const world = await makeWorld(), admin = await makeUser("ADMIN");
    const user = await prisma.user.create({ data: { name: "Karim", email: "karim@gmail.test", googleId: "g", emailVerified: new Date(), profile: { create: {} } } });
    const me: SessionUser = { id: user.id, name: user.name, email: user.email, role: "USER" };
    const app = await saveApplication(me, form(world, "other-address@test.dev"));
    for (const t of ["NID", "DRIVING_LICENSE", "PROFILE_PHOTO"] as const) await reviewDocument(admin, (await addDocument(me, app.id, t, await file())).id, "VERIFIED");
    await submitApplication(me, app.id);
    await decideApplication(admin, app.id, { decision: "APPROVED" });
    await dispatchEmails(50);
    return { world, admin, me, app };
  }
  const linkToken = () => /activate\?token=([\w-]+)/.exec([...fakes.mails].reverse().find((m) => /Congratulations/.test(m.subject))!.text)![1]!;

  it("approves the existing account and emails a one-time link, never a password", async () => {
    const { me, admin } = await approved();
    const u = await prisma.user.findUniqueOrThrow({ where: { id: me.id }, include: { trainerProfile: true } });
    expect(u).toMatchObject({ role: "TRAINER", passwordHash: null, phone: "01912345678" });
    expect(await prisma.user.count()).toBe(2);
    const mail = fakes.mails.find((m) => /Congratulations/.test(m.subject))!;
    expect(mail.to).toBe("karim@gmail.test"); // the account's address, not the one typed into the form
    expect(mail.text).toContain("/dashboard/trainer");
    expect(mail.text).toMatch(/Need help/);
    const token = linkToken();
    expect(JSON.stringify(await prisma.passwordResetToken.findMany())).not.toContain(token);
    await expect(resetPassword(token, "NewPass456")).rejects.toThrow(); // not a reset link

    await resendActivation(admin, u.trainerProfile!.id);
    await dispatchEmails(50);
    const fresh = linkToken();
    expect(fresh).not.toBe(token);
    await expect(checkActivationToken(token)).rejects.toThrow(/invalid or has expired/); // replaced
    expect(await checkActivationToken(fresh)).toEqual({ name: "Karim", email: "karim@gmail.test" });
    const r = await Promise.allSettled([activateTrainer(fresh, "NewPass456"), activateTrainer(fresh, "Other1234")]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    await expect(activateTrainer(fresh, "Third12345")).rejects.toThrow();
    await expect(resendActivation(admin, u.trainerProfile!.id)).rejects.toThrow(/already has a password/);
  });

  it("expires activation links", async () => {
    await approved();
    await prisma.passwordResetToken.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } });
    await expect(activateTrainer(linkToken(), "NewPass456")).rejects.toThrow(/expired/);
  });

  it("follows the configurable checklist and an admin's document request", async () => {
    const world = await makeWorld(), admin = await makeUser("ADMIN"), me = await makeUser();
    await saveApplicationSettings({ documents: { ...DEFAULT_APPLICATION_SETTINGS.documents, NID: "HIDDEN", PROFILE_PHOTO: "OPTIONAL", CERTIFICATE: "REQUIRED" }, dateOfBirth: "HIDDEN" });
    const app = await saveApplication(me, form(world, me.email));
    expect(app.dateOfBirth).toBeNull(); // not collected, even when sent
    await expect(addDocument(me, app.id, "NID", await file())).rejects.toThrow(/not needed/);
    const licence = await addDocument(me, app.id, "DRIVING_LICENSE", await file());
    await expect(submitApplication(me, app.id)).rejects.toThrow(/certificate/);
    const cert = await addDocument(me, app.id, "CERTIFICATE", await file());
    await submitApplication(me, app.id);
    for (const d of [licence, cert]) await reviewDocument(admin, d.id, "VERIFIED");
    await decideApplication(admin, app.id, { decision: "RESUBMISSION_REQUIRED", reason: "Please add your ID", documents: ["NID"] });
    await expect(submitApplication(me, app.id)).rejects.toThrow(/government ID/);
    const nid = await addDocument(me, app.id, "NID", await file());
    await submitApplication(me, app.id);
    await expect(decideApplication(admin, app.id, { decision: "APPROVED" })).rejects.toThrow(/government ID/);
    await reviewDocument(admin, nid.id, "VERIFIED");
    await decideApplication(admin, app.id, { decision: "APPROVED" });
    await dispatchEmails(50);
    expect(fakes.mails.map((m) => m.subject)).toEqual(expect.arrayContaining(["We received your RidePro trainer application", "Your RidePro trainer application needs a few changes"]));
  });

  it("allows one open application, also when two are saved at once", async () => {
    const world = await makeWorld(), me = await makeUser();
    await Promise.allSettled([saveApplication(me, form(world, me.email)), saveApplication(me, form(world, me.email))]);
    expect(await prisma.trainerApplication.count()).toBe(1);
  });

  it("accepts only real PDF, JPG and PNG documents", async () => {
    const up = (b: BlobPart, n: string, t: string) => validateUpload(new File([b], n, { type: t }), "document");
    await expect(up("%PDF-1.4 x", "a.pdf", "application/pdf")).resolves.toBeTruthy();
    await expect(up("<script>", "a.png", "image/png")).rejects.toThrow();
    await expect(up("MZ", "a.exe", "application/pdf")).rejects.toThrow();
    await expect(up("RIFF0000WEBPVP8 ", "a.webp", "image/webp")).rejects.toThrow();
  });
});

describe("administration", () => {
  it("students can reset a password, which also confirms their address", async () => {
    const u = await makeUser("USER", { verified: false });
    await resetPassword((await requestPasswordReset(u.email))!, "NewPass456!");
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).emailVerified).not.toBeNull();
  });

  it("closes and restores accounts, and protects open bookings", async () => {
    const { admin, student, a, book } = await setup();
    const b = await book(student);
    await expect(closeAccount(admin, student.id)).rejects.toThrow(/open booking/);
    await cancelBooking(admin, b.id, "Closing the account");
    await closeAccount(admin, student.id);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: student.id } })).deletedAt).not.toBeNull();
    await restoreAccount(admin, student.id);
    await expect(closeAccount(admin, admin.id)).rejects.toThrow();
    await closeAccount(admin, a.user.id);
    expect((await getPublicBikes()).length).toBe(1);
  });

  it("adds a trainer by upgrading the existing account, and edits them", async () => {
    const { world, admin } = await setup();
    const s = await createStudent(admin, { name: "Nadia", email: "nadia@gmail.test" });
    await expect(createStudent(admin, { name: "N", email: "nadia@gmail.test" })).rejects.toThrow(/already exists/);
    const input = { name: "Nadia Islam", email: "nadia@gmail.test", phone: "01812345678", headline: "Scooter trainer", bio: "Patient trainer with many years on the road and in the classroom.", drivingYears: 8, teachingYears: 3, licenseNumber: "DK-777", licenseCategory: "Motorcycle" as const, licenseVerified: true, specializations: ["Scooter Training" as const], areaIds: [world.mirpur.id], courseIds: [world.course.id], workingDays: [0, 1, 2, 3, 4, 5, 6] };
    const t = await createTrainer(admin, input);
    expect(await prisma.user.findUniqueOrThrow({ where: { id: s.id } })).toMatchObject({ role: "TRAINER", name: "Nadia Islam" });
    expect((await getCourseTrainers(world.course.id, world.mirpur.id)).some((x) => x.id === t.id)).toBe(true);
    await editTrainer(admin, t.id, { ...input, areaIds: [world.uttara.id] });
    expect((await prisma.trainerLocation.findMany({ where: { trainerId: t.id } })).map((l) => l.areaId)).toEqual([world.uttara.id]);
  });

  it("exports safe CSV files", async () => {
    const admin = await makeUser("ADMIN");
    await prisma.user.create({ data: { name: '=HYPERLINK("x")', email: "evil@test.dev", passwordHash: "hash-value" } });
    const csv = await exportCsv(admin, "users");
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).not.toContain("hash-value");
    for (const n of ["trainers", "applications", "bookings", "payments", "bikes", "contact-messages", "reviews"] as const) expect(await exportCsv(admin, n)).toContain(",");
    expect(await prisma.auditLog.count({ where: { action: "DATA_EXPORTED" } })).toBe(8);
  });

  it("deletes only the caller's own notifications", async () => {
    const a = await makeUser(), b = await makeUser();
    await notify([a, a, b].map((u) => ({ userId: u.id, type: "SYSTEM" as const, title: "t", body: "b" })));
    const rows = await prisma.notification.findMany();
    expect(await deleteNotifications(a.id, rows.map((r) => r.id))).toBe(2);
    await prisma.notification.updateMany({ data: { readAt: new Date() } });
    expect(await deleteNotifications(a.id, "read")).toBe(0);
    expect(await prisma.notification.count()).toBe(1);
  });

  it("keeps private files in the database when the host has no disk", async () => {
    process.env.STORAGE_DRIVER = "database";
    try {
      const key = await saveFile("documents", await file());
      expect((await readStoredFile(key)).equals(png)).toBe(true);
      const copy = await copyStoredFile(key, "avatars");
      await deleteStoredFile(key);
      await expect(readStoredFile(key)).rejects.toThrow();
      expect((await readStoredFile(copy)).equals(png)).toBe(true);
    } finally {
      delete process.env.STORAGE_DRIVER;
    }
  });
});
