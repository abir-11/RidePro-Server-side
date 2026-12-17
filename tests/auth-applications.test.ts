import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "~/lib/prisma";
import { verifyPassword } from "~/lib/password";
import { changePassword, registerUser, requestPasswordReset, resetPassword, sendVerificationEmail, verifyEmail } from "~/services/users";
import { addDocument, decideApplication, reviewDocument, saveApplication, submitApplication, authorizeDocumentAccess } from "~/services/applications";
import { validateUpload } from "~/lib/storage";
import { makeUser, makeWorld, resetDb } from "./helpers";

beforeEach(resetDb);

describe("registration & login credentials", () => {
  it("registers a USER with a bcrypt hash and never returns it", async () => {
    const u = await registerUser({ name: "Rina", email: "rina@test.dev", phone: "01712345678", password: "Strong123" });
    expect(u).not.toHaveProperty("passwordHash");
    expect(u.role).toBe("USER");
    const row = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(row.passwordHash).not.toBe("Strong123");
    expect(await verifyPassword("Strong123", row.passwordHash)).toBe(true);
  });
  it("rejects duplicate emails (case-insensitive) and phones", async () => {
    await registerUser({ name: "A", email: "dup@test.dev", phone: "01712345678", password: "Strong123" });
    await expect(registerUser({ name: "B", email: "DUP@test.dev", phone: "01812345678", password: "Strong123" })).rejects.toThrow(/already exists/);
    await expect(registerUser({ name: "C", email: "other@test.dev", phone: "01712345678", password: "Strong123" })).rejects.toThrow(/phone/);
  });
});

describe("email verification", () => {
  it("verifies once with a valid token", async () => {
    const u = await makeUser("USER", { verified: false });
    const token = (await sendVerificationEmail(u.id))!;
    await verifyEmail(token);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).emailVerified).not.toBeNull();
    await expect(verifyEmail(token)).rejects.toThrow(/invalid or has expired/);
  });
});

describe("password reset", () => {
  it("stores only a token hash, resets the password and expires the token after use", async () => {
    const u = await makeUser("USER", { password: "OldPass123" });
    const token = (await requestPasswordReset(u.email))!;
    const stored = await prisma.passwordResetToken.findFirstOrThrow({ where: { userId: u.id } });
    expect(stored.tokenHash).not.toBe(token);
    await resetPassword(token, "NewPass456");
    const row = await prisma.user.findUniqueOrThrow({ where: { id: u.id } });
    expect(await verifyPassword("NewPass456", row.passwordHash)).toBe(true);
    await expect(resetPassword(token, "Another789")).rejects.toThrow(/invalid or has expired/);
  });
  it("rejects expired tokens and is silent for unknown emails", async () => {
    const u = await makeUser();
    const token = (await requestPasswordReset(u.email))!;
    await prisma.passwordResetToken.updateMany({ where: { userId: u.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(resetPassword(token, "NewPass456")).rejects.toThrow(/expired/);
    expect(await requestPasswordReset("nobody@test.dev")).toBeNull();
  });
  it("requires the current password to change it", async () => {
    const u = await makeUser("USER", { password: "OldPass123" });
    await expect(changePassword(u.id, "wrong", "NewPass456")).rejects.toThrow(/incorrect/);
    await changePassword(u.id, "OldPass123", "NewPass456");
  });
});

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const pngFile = (name = "doc.png") => validateUpload(new File([png], name, { type: "image/png" }), "document");

async function draft(user: Awaited<ReturnType<typeof makeUser>>, world: Awaited<ReturnType<typeof makeWorld>>) {
  return saveApplication(user, {
    fullName: "Karim Trainer", email: user.email, phone: "01912345678", dateOfBirth: "1985-01-01", gender: "MALE", address: "House 1, Mirpur",
    divisionId: world.division.id, districtId: world.district.id, areaId: world.mirpur.id, drivingYears: 10, teachingYears: 4, licenseNumber: "DK-12345",
    licenseCategory: "Light (Car/Jeep/Microbus)", specializations: ["Basic Car Driving"], preferredAreaIds: [world.mirpur.id, world.uttara.id], workingDays: [0, 1],
    bio: "Experienced and patient instructor who has been teaching new drivers for four years in Dhaka.",
  });
}

describe("trainer application workflow", () => {
  it("applicant saves, uploads documents and submits; admins are notified", async () => {
    const world = await makeWorld();
    const admin = await makeUser("ADMIN");
    const user = await makeUser();
    const app = await draft(user, world);
    expect(app.status).toBe("DRAFT");
    await expect(submitApplication(user, app.id)).rejects.toThrow(/Please upload/);
    for (const t of ["NID", "DRIVING_LICENSE", "PROFILE_PHOTO"] as const) await addDocument(user, app.id, t, await pngFile());
    const submitted = await submitApplication(user, app.id);
    expect(submitted.status).toBe("SUBMITTED");
    expect(submitted).not.toHaveProperty("adminNotes");
    expect(await prisma.notification.count({ where: { userId: admin.id, type: "APPLICATION_SUBMITTED" } })).toBe(1);
    // Locked while under review
    await expect(addDocument(user, app.id, "OTHER", await pngFile())).rejects.toThrow(/only be changed/);
  });

  it("keeps documents private to the applicant and admins", async () => {
    const world = await makeWorld();
    const user = await makeUser();
    const admin = await makeUser("ADMIN");
    const stranger = await makeUser();
    const trainer = await makeUser("TRAINER");
    const app = await draft(user, world);
    const doc = await addDocument(user, app.id, "NID", await pngFile());
    await expect(authorizeDocumentAccess(user, doc.id)).resolves.toBeTruthy();
    await expect(authorizeDocumentAccess(admin, doc.id)).resolves.toBeTruthy();
    await expect(authorizeDocumentAccess(stranger, doc.id)).rejects.toThrow(/not found/i);
    await expect(authorizeDocumentAccess(trainer, doc.id)).rejects.toThrow(/not found/i);
    expect(doc).not.toHaveProperty("storageKey");
  });

  it("admin must verify documents, then approval grants the TRAINER role and profile", async () => {
    const world = await makeWorld();
    const admin = await makeUser("ADMIN");
    const user = await makeUser();
    const app = await draft(user, world);
    const docs = [];
    for (const t of ["NID", "DRIVING_LICENSE", "PROFILE_PHOTO"] as const) docs.push(await addDocument(user, app.id, t, await pngFile()));
    await submitApplication(user, app.id);
    await decideApplication(admin, app.id, { decision: "UNDER_REVIEW" });
    await expect(decideApplication(admin, app.id, { decision: "APPROVED" })).rejects.toThrow(/Verify these documents/);
    for (const d of docs) await reviewDocument(admin, d.id, "VERIFIED");
    await decideApplication(admin, app.id, { decision: "APPROVED", pricePerSession: 1500 });

    const u = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, include: { trainerProfile: { include: { locations: true, availability: true } } } });
    expect(u.role).toBe("TRAINER");
    expect(u.trainerProfile?.licenseVerified).toBe(true);
    expect(u.trainerProfile?.locations).toHaveLength(2);
    expect(u.trainerProfile?.availability).toHaveLength(2);
    expect(u.avatarKey).toMatch(/^avatars\//);
    expect(await prisma.auditLog.count({ where: { action: "TRAINER_APPLICATION_APPROVED", targetId: app.id } })).toBe(1);
    expect(await prisma.trainerApplicationEvent.count({ where: { applicationId: app.id } })).toBeGreaterThanOrEqual(4);
  });

  it("admin can request resubmission, applicant fixes and resubmits, admin rejects with reason", async () => {
    const world = await makeWorld();
    const admin = await makeUser("ADMIN");
    const user = await makeUser();
    const app = await draft(user, world);
    for (const t of ["NID", "DRIVING_LICENSE", "PROFILE_PHOTO"] as const) await addDocument(user, app.id, t, await pngFile());
    await submitApplication(user, app.id);
    await decideApplication(admin, app.id, { decision: "RESUBMISSION_REQUIRED", reason: "Licence photo is blurry" });
    await addDocument(user, app.id, "DRIVING_LICENSE", await pngFile("clear.png"));
    expect((await submitApplication(user, app.id)).status).toBe("SUBMITTED");
    await decideApplication(admin, app.id, { decision: "REJECTED", reason: "Licence category does not match" });
    const after = await prisma.trainerApplication.findUniqueOrThrow({ where: { id: app.id } });
    expect(after.status).toBe("REJECTED");
    expect(after.decisionReason).toMatch(/category/);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: user.id } })).role).toBe("USER");
    expect(await prisma.notification.count({ where: { userId: user.id, type: "APPLICATION_UPDATE" } })).toBeGreaterThanOrEqual(3);
  });

  it("non-students cannot apply and one open application per user", async () => {
    const world = await makeWorld();
    const trainer = await makeUser("TRAINER");
    await expect(draft(trainer, world)).rejects.toThrow(/Only student/);
    const user = await makeUser();
    const a = await draft(user, world);
    const b = await draft(user, world); // updates the same draft
    expect(b.id).toBe(a.id);
  });
});
