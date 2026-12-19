import type { ApplicationStatus, DocumentType, Prisma } from "@prisma/client";
import type { z } from "zod";
import { prisma, type Tx } from "~/config/database";
import { env } from "~/config/env";
import type { SessionUser } from "~/modules/auth/auth.model";
import { createActivationLink } from "~/modules/auth/auth.service";
import { kickEmails, queueEventMail } from "~/modules/email/email.service";
import { notify, notifyAdmins } from "~/modules/notification/notification.service";
import { DOCUMENT_TYPES, getApplicationSettings } from "~/modules/settings/settings.service";
import { audit } from "~/shared/audit";
import { badRequest, conflict, forbidden, notFound } from "~/shared/errors";
import { copyStoredFile, deleteStoredFile, readStoredFile, saveFile, type ValidatedFile } from "~/shared/storage";
import { dateOnly } from "~/shared/time";
import { slugify } from "~/shared/utils";
import { slice } from "~/shared/validation";
import type { ApplicationInput, applicationListQuery } from "./application.validation";

export const EDITABLE: ApplicationStatus[] = ["DRAFT", "RESUBMISSION_REQUIRED"];

export const OPEN: ApplicationStatus[] = ["DRAFT", "SUBMITTED", "UNDER_REVIEW", "RESUBMISSION_REQUIRED"];

const docName = (t: DocumentType) => (t === "NID" ? "government ID" : t === "DRIVING_LICENSE" ? "driving licence" : t.replace(/_/g, " ").toLowerCase());

/** Document types this application still needs: the admin's checklist plus anything asked for in a review. */
async function missingDocuments(app: { requestedDocuments: DocumentType[]; reviewedAt: Date | null }, docs: { type: DocumentType; status: string; createdAt: Date }[], verifiedOnly = false) {
  const { documents } = await getApplicationSettings();
  const good = (d: { status: string }) => (verifiedOnly ? d.status === "VERIFIED" : d.status !== "REJECTED");
  const required = DOCUMENT_TYPES.filter((t) => documents[t] === "REQUIRED" && !docs.some((d) => d.type === t && good(d)));
  // A document an admin asked for must be newer than that request, unless it was already verified.
  const asked = app.requestedDocuments.filter((t) => !docs.some((d) => d.type === t && good(d) && (d.status === "VERIFIED" || !app.reviewedAt || d.createdAt > app.reviewedAt)));
  return [...new Set<DocumentType>([...required, ...asked])];
}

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
  previousExperience: true,
  qualifications: true,
  requestedDocuments: true,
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
  const { dateOfBirth: dobRule } = await getApplicationSettings();
  if (dobRule === "REQUIRED" && !input.dateOfBirth) throw badRequest("Enter your date of birth.");
  await validateLocations(input);
  const data = {
    ...input,
    previousExperience: input.previousExperience || null,
    qualifications: input.qualifications || null,
    dateOfBirth: input.dateOfBirth && dobRule !== "HIDDEN" ? dateOnly(input.dateOfBirth) : null,
    workingDays: [...new Set(input.workingDays)].sort(),
    preferredAreaIds: [...new Set(input.preferredAreaIds)],
  };
  const open = await prisma.trainerApplication.findFirst({ where: { userId: user.id, status: { in: OPEN } } });
  if (open) {
    if (!EDITABLE.includes(open.status)) throw conflict("Your application is being reviewed and cannot be edited right now.");
    return prisma.trainerApplication.update({ where: { id: open.id }, data, select: applicantSelect });
  }
  try {
    return await prisma.trainerApplication.create({
      data: { ...data, userId: user.id, status: "DRAFT", events: { create: { toStatus: "DRAFT", actorId: user.id } } },
      select: applicantSelect,
    });
  } catch (e) {
    // "trainer_application_one_open" stops two open applications, also when both are sent at once.
    if ((e as { code?: string }).code === "P2002") throw conflict("You already have an open application.");
    throw e;
  }
}

async function ownEditable(user: SessionUser, applicationId: string) {
  const app = await prisma.trainerApplication.findUnique({ where: { id: applicationId } });
  if (!app || app.userId !== user.id) throw notFound("Application not found.");
  if (!EDITABLE.includes(app.status)) throw conflict("Documents can only be changed while the application is a draft or needs resubmission.");
  return app;
}

export async function addDocument(user: SessionUser, applicationId: string, type: DocumentType, file: ValidatedFile) {
  const app = await ownEditable(user, applicationId);
  const { documents } = await getApplicationSettings();
  if (documents[type] === "HIDDEN" && !app.requestedDocuments.includes(type)) throw badRequest("This document is not needed.");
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
  const docs = await prisma.trainerDocument.findMany({ where: { applicationId: app.id, deletedAt: null }, select: { type: true, status: true, createdAt: true } });
  const missing = await missingDocuments(app, docs);
  if (missing.length) throw badRequest(`Please upload: ${missing.map(docName).join(", ")}.`, { missing });

  const updated = await prisma.$transaction(async (tx) => {
    const r = await tx.trainerApplication.updateMany({ where: { id: app.id, status: app.status }, data: { status: "SUBMITTED", submittedAt: new Date() } });
    if (r.count === 0) throw conflict("Application status changed. Please refresh.");
    await tx.trainerApplicationEvent.create({ data: { applicationId: app.id, actorId: user.id, fromStatus: app.status, toStatus: "SUBMITTED" } });
    await notifyAdmins(
      { type: "APPLICATION_SUBMITTED", title: app.status === "DRAFT" ? "New trainer application" : "Trainer application resubmitted", body: `${app.fullName} submitted a trainer application.`, link: `/dashboard/admin/applications/${app.id}` },
      tx,
    );
    await notify({ userId: user.id, type: "APPLICATION_UPDATE", title: "Application submitted", body: "Thanks! Our team will review your documents within 2–3 working days.", link: "/become-a-trainer" }, tx);
    const saved = await tx.trainerApplication.findUniqueOrThrow({ where: { id: app.id }, select: applicantSelect });
    await queueEventMail(
      {
        key: `application:${app.id}:submitted:${saved.submittedAt!.getTime()}`,
        event: "application.submitted",
        to: user.email,
        subject: "We received your RidePro trainer application",
        content: { title: "Application received", lines: [`Hi ${app.fullName},`, "Thanks for applying to teach with RidePro. Our team checks every document and usually answers within 2 to 3 working days."], cta: { label: "See application status", url: `${env.appUrl}/become-a-trainer` } },
      },
      tx,
    );
    return saved;
  });
  await kickEmails();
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

export async function uniqueTrainerSlug(name: string) {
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
  | { decision: "RESUBMISSION_REQUIRED"; reason: string; documents?: DocumentType[] };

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
    const missing = await missingDocuments(app, app.documents, true);
    if (missing.length) throw badRequest(`Verify these documents before approving: ${missing.map(docName).join(", ")}.`, { missing });
    if (app.user.deletedAt || app.user.role === "ADMIN") throw conflict("This account cannot become a trainer.");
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
        ...(d.decision === "RESUBMISSION_REQUIRED" ? { requestedDocuments: [...new Set(d.documents ?? [])] } : {}),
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
      const phoneTaken = !app.user.phone && (await tx.user.count({ where: { phone: app.phone } }));
      await tx.user.update({ where: { id: app.userId }, data: { role: "TRAINER", ...(avatarKey ? { avatarKey } : {}), ...(app.user.phone || phoneTaken ? {} : { phone: app.phone }) } });
      await queueApprovalMail(tx, app.user, id);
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
    if (d.decision === "REJECTED" || d.decision === "RESUBMISSION_REQUIRED") {
      const revise = d.decision === "RESUBMISSION_REQUIRED";
      const wanted = revise ? (d.documents ?? []).map(docName).join(", ") : "";
      await queueEventMail(
        {
          key: `application:${id}:${d.decision.toLowerCase()}:${app.submittedAt?.getTime() ?? 0}`,
          event: revise ? "application.revision" : "application.rejected",
          to: app.user.email,
          subject: revise ? "Your RidePro trainer application needs a few changes" : "About your RidePro trainer application",
          content: {
            title: revise ? "Please update your application" : "Your application was not approved",
            lines: [`Hi ${app.fullName},`, revise ? "We looked at your application and need a few changes before we can approve it." : "Thank you for your interest in teaching with RidePro. We cannot approve your application this time."],
            facts: [[revise ? "What to change" : "Reason", d.reason], ...(wanted ? ([["Documents to upload", wanted]] as [string, string][]) : [])],
            cta: { label: revise ? "Update your application" : "View application", url: `${env.appUrl}/become-a-trainer` },
          },
        },
        tx,
      );
    }
  });

  await kickEmails();
}

/** Congratulates a new trainer and gives them a one-time link to choose their own password. */
export async function queueApprovalMail(tx: Tx, user: { id: string; name: string; email: string; passwordHash: string | null }, stamp: string) {
  const link = user.passwordHash ? null : await createActivationLink(user.id, tx);
  await queueEventMail(
    {
      key: `application:${stamp}:approved${link ? `:${link.id}` : ""}`,
      event: "application.approved",
      to: user.email,
      subject: "Congratulations, you are a RidePro trainer",
      secret: !!link,
      content: {
        title: "Congratulations, you are approved!",
        lines: [
          `Hi ${user.name},`,
          "Your trainer application is approved and your account is now a trainer account. Welcome to the team.",
          link ? `Use the button below to choose your own password. The link works once and expires in ${link.days} days. You can also keep signing in with Google.` : "Sign in with your email and password, or with Google.",
          "Next, set your courses, training areas and weekly hours so we can assign students to you.",
        ],
        facts: [["Registered email", user.email], ["Trainer dashboard", `${env.appUrl}/dashboard/trainer`]],
        cta: link ? { label: "Activate your account", url: link.url } : { label: "Open your dashboard", url: `${env.appUrl}/dashboard/trainer` },
        footnote: "RidePro never sends passwords by email and will never ask for yours.",
      },
    },
    tx,
  );
}

/** Sends a trainer a new activation link, for example when the first one expired. */
export async function resendActivation(admin: SessionUser, trainerId: string) {
  const t = await prisma.trainerProfile.findUnique({ where: { id: trainerId }, select: { user: { select: { id: true, name: true, email: true, passwordHash: true, role: true, status: true, deletedAt: true } } } });
  if (!t || t.user.role !== "TRAINER" || t.user.deletedAt) throw notFound("Trainer not found.");
  if (t.user.status !== "ACTIVE") throw conflict("This account is suspended.");
  if (t.user.passwordHash) throw conflict("This trainer already has a password.");
  await prisma.$transaction(async (tx) => {
    await queueApprovalMail(tx, t.user, trainerId);
    await audit({ actorId: admin.id, action: "TRAINER_ACTIVATION_SENT", targetType: "TrainerProfile", targetId: trainerId }, tx);
  });
  await kickEmails();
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

export async function listApplications(f: z.output<typeof applicationListQuery>) {
  const where: Prisma.TrainerApplicationWhereInput = f.status ? { status: f.status } : { status: { not: "DRAFT" } };
  if (f.q) where.OR = [{ fullName: { contains: f.q, mode: "insensitive" } }, { email: { contains: f.q, mode: "insensitive" } }, { licenseNumber: { contains: f.q, mode: "insensitive" } }];
  const select = { id: true, fullName: true, email: true, phone: true, status: true, submittedAt: true, drivingYears: true, licenseCategory: true, _count: { select: { documents: { where: { deletedAt: null } } } } } satisfies Prisma.TrainerApplicationSelect;
  const [items, total] = await Promise.all([prisma.trainerApplication.findMany({ where, select, orderBy: [{ submittedAt: "desc" }, { createdAt: "desc" }], ...slice(f) }), prisma.trainerApplication.count({ where })]);
  return { items, total, page: f.page, pageSize: f.pageSize };
}

/** A private document for its owner or an administrator. Every look by an administrator is recorded. */
export async function openDocument(me: SessionUser, docId: string, ip: string) {
  const doc = await authorizeDocumentAccess(me, docId);
  const content = await readStoredFile(doc.storageKey);
  if (me.role === "ADMIN") await audit({ actorId: me.id, action: "DOCUMENT_VIEWED", targetType: "TrainerDocument", targetId: doc.id, ipAddress: ip });
  return { content, mimeType: doc.mimeType, name: doc.originalName };
}
