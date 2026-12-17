import type { ApplicationStatus, DocumentType, Prisma } from "@prisma/client";
import { prisma } from "~/lib/prisma";
import { badRequest, conflict, forbidden, notFound } from "~/lib/errors";
import type { SessionUser } from "~/lib/session";
import type { ApplicationInput } from "~/lib/validations/trainer";
import { dateOnly } from "~/lib/time";
import { audit } from "~/lib/audit";
import { slugify } from "~/lib/utils";
import { copyStoredFile, deleteStoredFile, saveFile, type ValidatedFile } from "~/lib/storage";
import { sendEmailSoon, simpleHtml } from "~/lib/email";
import { env } from "~/lib/env";
import { notify, notifyAdmins } from "./notifications";

export const EDITABLE: ApplicationStatus[] = ["DRAFT", "RESUBMISSION_REQUIRED"];
export const OPEN: ApplicationStatus[] = ["DRAFT", "SUBMITTED", "UNDER_REVIEW", "RESUBMISSION_REQUIRED"];
export const REQUIRED_DOCUMENTS: DocumentType[] = ["NID", "DRIVING_LICENSE", "PROFILE_PHOTO"];

/** Fields an applicant may see about their own application (no internal admin notes). */
export const applicantSelect = {
  id: true,
  status: true,
  fullName: true,
  email: true,
  phone: true,
  dateOfBirth: true,
  gender: true,
  address: true,
  divisionId: true,
  districtId: true,
  areaId: true,
  drivingYears: true,
  teachingYears: true,
  licenseNumber: true,
  licenseCategory: true,
  specializations: true,
  preferredAreaIds: true,
  workingDays: true,
  bio: true,
  decisionReason: true,
  submittedAt: true,
  reviewedAt: true,
  createdAt: true,
  updatedAt: true,
  documents: {
    where: { deletedAt: null },
    select: { id: true, type: true, originalName: true, mimeType: true, sizeBytes: true, status: true, reviewNote: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  },
  events: { where: { isInternal: false }, select: { id: true, toStatus: true, note: true, createdAt: true }, orderBy: { createdAt: "asc" } },
} satisfies Prisma.TrainerApplicationSelect;

export async function listMyApplications(userId: string) {
  return prisma.trainerApplication.findMany({ where: { userId }, select: applicantSelect, orderBy: { createdAt: "desc" } });
}

async function validateLocations(input: ApplicationInput) {
  const area = await prisma.area.findFirst({
    where: { id: input.areaId, districtId: input.districtId, district: { divisionId: input.divisionId } },
    select: { id: true },
  });
  if (!area) throw badRequest("The selected division, district and area do not match.");
  const prefs = await prisma.area.count({ where: { id: { in: input.preferredAreaIds }, isActive: true } });
  if (prefs !== new Set(input.preferredAreaIds).size) throw badRequest("One or more training locations are invalid.");
}

/** Creates or updates the caller's open, editable application. */
export async function saveApplication(user: SessionUser, input: ApplicationInput) {
  if (user.role !== "USER") throw forbidden("Only student accounts can apply to become a trainer.");
  if (env.requireEmailVerification) {
    const u = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { emailVerified: true } });
    if (!u.emailVerified) throw forbidden("Please verify your email address before applying.");
  }
  await validateLocations(input);
  const data = {
    ...input,
    dateOfBirth: dateOnly(input.dateOfBirth),
    workingDays: [...new Set(input.workingDays)].sort(),
    preferredAreaIds: [...new Set(input.preferredAreaIds)],
  };
  const open = await prisma.trainerApplication.findFirst({ where: { userId: user.id, status: { in: OPEN } } });
  if (open) {
    if (!EDITABLE.includes(open.status)) throw conflict("Your application is being reviewed and cannot be edited right now.");
    return prisma.trainerApplication.update({ where: { id: open.id }, data, select: applicantSelect });
  }
  return prisma.trainerApplication.create({
    data: { ...data, userId: user.id, status: "DRAFT", events: { create: { toStatus: "DRAFT", actorId: user.id } } },
    select: applicantSelect,
  });
}

async function ownEditable(user: SessionUser, applicationId: string) {
  const app = await prisma.trainerApplication.findUnique({ where: { id: applicationId } });
  if (!app || app.userId !== user.id) throw notFound("Application not found.");
  if (!EDITABLE.includes(app.status)) throw conflict("Documents can only be changed while the application is a draft or needs resubmission.");
  return app;
}

export async function addDocument(user: SessionUser, applicationId: string, type: DocumentType, file: ValidatedFile) {
  const app = await ownEditable(user, applicationId);
  const count = await prisma.trainerDocument.count({ where: { applicationId: app.id, deletedAt: null } });
  if (count >= 12) throw badRequest("You can upload at most 12 documents.");
  if (type === "PROFILE_PHOTO" && !file.mime.startsWith("image/")) throw badRequest("Profile photo must be an image.");
  const key = await saveFile("documents", file);
  // Replace earlier pending/rejected file of the same single-instance type.
  if (type !== "OTHER" && type !== "EXPERIENCE_CERTIFICATE") {
    const old = await prisma.trainerDocument.findMany({ where: { applicationId: app.id, type, deletedAt: null, status: { not: "VERIFIED" } } });
    for (const o of old) {
      await prisma.trainerDocument.update({ where: { id: o.id }, data: { deletedAt: new Date() } });
      await deleteStoredFile(o.storageKey);
    }
  }
  return prisma.trainerDocument.create({
    data: { applicationId: app.id, type, storageKey: key, originalName: file.originalName, mimeType: file.mime, sizeBytes: file.size, sha256: file.sha256 },
    select: { id: true, type: true, originalName: true, mimeType: true, sizeBytes: true, status: true, createdAt: true },
  });
}

export async function removeDocument(user: SessionUser, documentId: string) {
  const doc = await prisma.trainerDocument.findUnique({ where: { id: documentId } });
  if (!doc || doc.deletedAt) throw notFound("Document not found.");
  await ownEditable(user, doc.applicationId);
  if (doc.status === "VERIFIED") throw conflict("Verified documents cannot be removed.");
  await prisma.trainerDocument.update({ where: { id: doc.id }, data: { deletedAt: new Date() } });
  await deleteStoredFile(doc.storageKey);
}

export async function submitApplication(user: SessionUser, applicationId: string) {
  const app = await ownEditable(user, applicationId);
  const docs = await prisma.trainerDocument.findMany({ where: { applicationId: app.id, deletedAt: null }, select: { type: true, status: true } });
  const missing = REQUIRED_DOCUMENTS.filter((t) => !docs.some((d) => d.type === t && d.status !== "REJECTED"));
  if (missing.length) throw badRequest(`Please upload: ${missing.map((m) => m.replace(/_/g, " ").toLowerCase()).join(", ")}.`, { missing });

  const updated = await prisma.$transaction(async (tx) => {
    const r = await tx.trainerApplication.updateMany({ where: { id: app.id, status: app.status }, data: { status: "SUBMITTED", submittedAt: new Date() } });
    if (r.count === 0) throw conflict("Application status changed. Please refresh.");
    await tx.trainerApplicationEvent.create({ data: { applicationId: app.id, actorId: user.id, fromStatus: app.status, toStatus: "SUBMITTED" } });
    await notifyAdmins(
      { type: "APPLICATION_SUBMITTED", title: app.status === "DRAFT" ? "New trainer application" : "Trainer application resubmitted", body: `${app.fullName} submitted a trainer application.`, link: `/dashboard/admin/applications/${app.id}` },
      tx,
    );
    await notify({ userId: user.id, type: "APPLICATION_UPDATE", title: "Application submitted", body: "Thanks! Our team will review your documents within 2–3 working days.", link: "/become-a-trainer" }, tx);
    return tx.trainerApplication.findUniqueOrThrow({ where: { id: app.id }, select: applicantSelect });
  });
  return updated;
}

// ───────────── Admin side ─────────────

export async function adminGetApplication(id: string) {
  const app = await prisma.trainerApplication.findUnique({
    where: { id },
    include: {
      user: { select: { id: true, name: true, email: true, phone: true, createdAt: true, emailVerified: true } },
      reviewedBy: { select: { name: true } },
      documents: { where: { deletedAt: null }, orderBy: { createdAt: "asc" }, include: { verifiedBy: { select: { name: true } } } },
      events: { orderBy: { createdAt: "asc" }, include: { actor: { select: { name: true, role: true } } } },
    },
  });
  if (!app) throw notFound("Application not found.");
  const ids = [app.divisionId, app.districtId, app.areaId].filter(Boolean) as string[];
  const [division, district, area, preferredAreas] = await Promise.all([
    app.divisionId ? prisma.division.findUnique({ where: { id: app.divisionId }, select: { name: true } }) : null,
    app.districtId ? prisma.district.findUnique({ where: { id: app.districtId }, select: { name: true } }) : null,
    app.areaId ? prisma.area.findUnique({ where: { id: app.areaId }, select: { name: true } }) : null,
    prisma.area.findMany({ where: { id: { in: app.preferredAreaIds } }, select: { id: true, name: true, district: { select: { name: true } } } }),
  ]);
  void ids;
  // never expose storage keys or file hashes
  const documents = app.documents.map((doc) => {
    const d: Partial<typeof doc> = { ...doc };
    delete d.storageKey;
    delete d.sha256;
    return d as Omit<typeof doc, "storageKey" | "sha256">;
  });
  return { ...app, documents, locationNames: { division: division?.name, district: district?.name, area: area?.name }, preferredAreas };
}

export async function adminAddNote(admin: SessionUser, id: string, note: string) {
  const app = await prisma.trainerApplication.findUnique({ where: { id } });
  if (!app) throw notFound("Application not found.");
  await prisma.$transaction([
    prisma.trainerApplication.update({ where: { id }, data: { adminNotes: [app.adminNotes, `[${new Date().toISOString().slice(0, 16).replace("T", " ")}] ${admin.name}: ${note}`].filter(Boolean).join("\n") } }),
    prisma.trainerApplicationEvent.create({ data: { applicationId: id, actorId: admin.id, fromStatus: app.status, toStatus: app.status, note, isInternal: true } }),
  ]);
  await audit({ actorId: admin.id, action: "TRAINER_APPLICATION_NOTE", targetType: "TrainerApplication", targetId: id });
}

async function uniqueTrainerSlug(name: string) {
  const base = slugify(name) || "trainer";
  for (let i = 0; i < 50; i++) {
    const slug = i === 0 ? base : `${base}-${i + 1}`;
    if (!(await prisma.trainerProfile.findUnique({ where: { slug }, select: { id: true } }))) return slug;
  }
  return `${base}-${Date.now().toString(36)}`;
}

type Decision =
  | { decision: "UNDER_REVIEW"; note?: string }
  | { decision: "APPROVED"; note?: string; pricePerSession?: number }
  | { decision: "REJECTED"; reason: string }
  | { decision: "RESUBMISSION_REQUIRED"; reason: string };

const ALLOWED_FROM: Record<Decision["decision"], ApplicationStatus[]> = {
  UNDER_REVIEW: ["SUBMITTED"],
  APPROVED: ["SUBMITTED", "UNDER_REVIEW"],
  REJECTED: ["SUBMITTED", "UNDER_REVIEW", "RESUBMISSION_REQUIRED"],
  RESUBMISSION_REQUIRED: ["SUBMITTED", "UNDER_REVIEW"],
};

export async function decideApplication(admin: SessionUser, id: string, d: Decision, ip?: string) {
  if (admin.role !== "ADMIN") throw forbidden();
  const app = await prisma.trainerApplication.findUnique({ where: { id }, include: { documents: { where: { deletedAt: null } }, user: true } });
  if (!app) throw notFound("Application not found.");
  if (!ALLOWED_FROM[d.decision].includes(app.status)) throw conflict(`Cannot change an application from ${app.status} to ${d.decision}.`);

  if (d.decision === "APPROVED") {
    const missing = REQUIRED_DOCUMENTS.filter((t) => !app.documents.some((doc) => doc.type === t && doc.status === "VERIFIED"));
    if (missing.length) throw badRequest(`Verify these documents before approving: ${missing.join(", ")}.`);
    if (app.user.status !== "ACTIVE") throw conflict("The applicant's account is suspended.");
  }

  const note = d.decision === "REJECTED" || d.decision === "RESUBMISSION_REQUIRED" ? d.reason : d.note;
  const photo = app.documents.find((doc) => doc.type === "PROFILE_PHOTO");
  const avatarKey = d.decision === "APPROVED" && photo ? await copyStoredFile(photo.storageKey, "avatars") : null;
  const slug = d.decision === "APPROVED" ? await uniqueTrainerSlug(app.fullName) : null;

  await prisma.$transaction(async (tx) => {
    const r = await tx.trainerApplication.updateMany({
      where: { id, status: app.status },
      data: {
        status: d.decision,
        reviewedAt: new Date(),
        reviewedById: admin.id,
        ...(d.decision === "REJECTED" || d.decision === "RESUBMISSION_REQUIRED" ? { decisionReason: d.reason } : {}),
      },
    });
    if (r.count === 0) throw conflict("Application changed meanwhile. Please refresh.");
    await tx.trainerApplicationEvent.create({ data: { applicationId: id, actorId: admin.id, fromStatus: app.status, toStatus: d.decision, note } });

    if (d.decision === "APPROVED") {
      const existing = await tx.trainerProfile.findUnique({ where: { userId: app.userId } });
      const profileData = {
        headline: `${app.specializations[0] ?? "Driving"} trainer · ${app.drivingYears}+ years on the road`,
        bio: app.bio,
        gender: app.gender,
        drivingYears: app.drivingYears,
        teachingYears: app.teachingYears,
        licenseNumber: app.licenseNumber,
        licenseCategory: app.licenseCategory,
        licenseVerified: true,
        specializations: app.specializations,
        baseDistrictId: app.districtId,
        isSuspended: false,
        approvedAt: new Date(),
      };
      const profile = existing
        ? await tx.trainerProfile.update({ where: { id: existing.id }, data: profileData })
        : await tx.trainerProfile.create({ data: { ...profileData, userId: app.userId, slug: slug!, pricePerSession: d.pricePerSession ?? 1000 } });
      for (const areaId of app.preferredAreaIds) {
        await tx.trainerLocation.upsert({ where: { trainerId_areaId: { trainerId: profile.id, areaId } }, create: { trainerId: profile.id, areaId }, update: {} });
      }
      // Default weekly hours on the chosen working days (trainer can edit later).
      if ((await tx.availability.count({ where: { trainerId: profile.id } })) === 0) {
        await tx.availability.createMany({
          data: app.workingDays.map((dow) => ({ trainerId: profile.id, dayOfWeek: dow, startMinute: 9 * 60, endMinute: 17 * 60, slotMinutes: 60, breakStartMinute: 13 * 60, breakEndMinute: 14 * 60 })),
        });
      }
      await tx.user.update({ where: { id: app.userId }, data: { role: "TRAINER", ...(avatarKey ? { avatarKey } : {}) } });
    }

    const messages: Record<Decision["decision"], { title: string; body: string }> = {
      UNDER_REVIEW: { title: "Application under review", body: "An administrator has started reviewing your trainer application." },
      APPROVED: { title: "You're a verified RidePro trainer!", body: "Your application was approved. Set up your courses and availability in the trainer dashboard." },
      REJECTED: { title: "Trainer application not approved", body: `Unfortunately your application was not approved. Reason: ${note}` },
      RESUBMISSION_REQUIRED: { title: "Action needed on your application", body: `Please update your application or documents. Note from our team: ${note}` },
    };
    const m = messages[d.decision];
    await notify({ userId: app.userId, type: "APPLICATION_UPDATE", title: m.title, body: m.body, link: d.decision === "APPROVED" ? "/dashboard/trainer" : "/become-a-trainer" }, tx);
    const action = ({ UNDER_REVIEW: "TRAINER_APPLICATION_UNDER_REVIEW", APPROVED: "TRAINER_APPLICATION_APPROVED", REJECTED: "TRAINER_APPLICATION_REJECTED", RESUBMISSION_REQUIRED: "TRAINER_APPLICATION_RESUBMISSION" } as const)[d.decision];
    await audit({ actorId: admin.id, action, targetType: "TrainerApplication", targetId: id, metadata: { applicant: app.userId, from: app.status, note: note ?? null }, ipAddress: ip }, tx);
  });

  const m = { UNDER_REVIEW: "is now under review", APPROVED: "has been approved", REJECTED: "was not approved", RESUBMISSION_REQUIRED: "needs a few changes" }[d.decision];
  await sendEmailSoon({
    to: app.email,
    subject: `Your RidePro trainer application ${m}`,
    text: `Hi ${app.fullName},\n\nYour trainer application ${m}.${note ? `\n\nNote: ${note}` : ""}\n\nView it at ${env.appUrl}/become-a-trainer`,
    html: simpleHtml(`Your application ${m}`, [`Hi ${app.fullName},`, `Your trainer application ${m}.`, ...(note ? [`Note: ${note}`] : [])], { label: "View application", url: `${env.appUrl}/become-a-trainer` }),
  });
}

export async function reviewDocument(admin: SessionUser, documentId: string, status: "VERIFIED" | "REJECTED", note?: string) {
  const doc = await prisma.trainerDocument.findUnique({ where: { id: documentId }, include: { application: { select: { id: true, userId: true, status: true } } } });
  if (!doc || doc.deletedAt) throw notFound("Document not found.");
  await prisma.$transaction(async (tx) => {
    await tx.trainerDocument.update({ where: { id: doc.id }, data: { status, reviewNote: note || null, verifiedById: admin.id, verifiedAt: new Date() } });
    await tx.trainerApplicationEvent.create({
      data: { applicationId: doc.applicationId, actorId: admin.id, fromStatus: doc.application.status, toStatus: doc.application.status, note: `${doc.type.replace(/_/g, " ")} ${status.toLowerCase()}${note ? `: ${note}` : ""}`, isInternal: status === "VERIFIED" },
    });
    if (status === "REJECTED")
      await notify({ userId: doc.application.userId, type: "APPLICATION_UPDATE", title: "A document was rejected", body: `Your ${doc.type.replace(/_/g, " ").toLowerCase()} could not be verified.${note ? ` ${note}` : ""}`, link: "/become-a-trainer" }, tx);
    await audit({ actorId: admin.id, action: status === "VERIFIED" ? "DOCUMENT_VERIFIED" : "DOCUMENT_REJECTED", targetType: "TrainerDocument", targetId: doc.id, metadata: { applicationId: doc.applicationId, type: doc.type, note: note ?? null } }, tx);
  });
}

/** Returns the document if the caller may view it: an admin, or the applicant who uploaded it. */
export async function authorizeDocumentAccess(user: SessionUser, documentId: string) {
  const doc = await prisma.trainerDocument.findUnique({ where: { id: documentId }, include: { application: { select: { userId: true } } } });
  if (!doc || doc.deletedAt) throw notFound("Document not found.");
  if (user.role !== "ADMIN" && doc.application.userId !== user.id) throw notFound("Document not found.");
  return doc;
}
