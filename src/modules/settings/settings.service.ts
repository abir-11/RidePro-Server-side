import type { DocumentType, Prisma } from "@prisma/client";
import { prisma, type Tx } from "~/config/database";
import { env } from "~/config/env";
import type { SessionUser } from "~/modules/auth/auth.model";
import { audit, type AuditAction } from "~/shared/audit";
import { cached } from "~/shared/cache";

export type PlatformSettings = {
  cancellationWindowHours: number; // students may cancel up to N hours before start
  platformFeePercent: number;
  bookingHorizonDays: number; // how far ahead students can book
  minLeadHours: number; // earliest bookable time from now
};

export const DEFAULT_SETTINGS: PlatformSettings = {
  cancellationWindowHours: 12,
  platformFeePercent: 10,
  bookingHorizonDays: 45,
  minLeadHours: 2,
};

/** Manual bKash payment details shown to students. The QR file itself stays in private storage. */
export type PaymentSettings = {
  isActive: boolean;
  bkashNumber: string;
  accountType: "PERSONAL" | "AGENT" | "MERCHANT";
  instructions: string;
  qrKey: string | null;
  qrVersion: number;
};

export const DEFAULT_PAYMENT_SETTINGS: PaymentSettings = {
  isActive: false,
  bkashNumber: "",
  accountType: "PERSONAL",
  instructions: "Open bKash and scan the QR code, or send money to the number shown.\nPay the exact payable amount and use your booking ID as the reference.\nCopy the transaction ID (TrxID) from the bKash confirmation and submit it here.",
  qrKey: null,
  qrVersion: 0,
};

/** Switches and public contact details only. API credentials live in environment variables. */
export type MessagingSettings = {
  whatsappLink: string;
  whatsappEnabled: boolean;
  smsEnabled: boolean;
  adminAlertPhone: string;
};

export const DEFAULT_MESSAGING_SETTINGS: MessagingSettings = {
  whatsappLink: "https://wa.me/message/XNM66DZNA6HSC1",
  whatsappEnabled: true,
  smsEnabled: false,
  adminAlertPhone: "",
};

/** Which documents and details a trainer application asks for. Nothing marked HIDDEN is collected. */
export const DOCUMENT_TYPES = ["NID", "DRIVING_LICENSE", "PROFILE_PHOTO", "CERTIFICATE", "TRAINING_QUALIFICATION", "EXPERIENCE_CERTIFICATE", "OTHER"] as const satisfies readonly DocumentType[];

export type DocumentRule = "REQUIRED" | "OPTIONAL" | "HIDDEN";

export type ApplicationSettings = { documents: Record<(typeof DOCUMENT_TYPES)[number], DocumentRule>; dateOfBirth: DocumentRule };

export const DEFAULT_APPLICATION_SETTINGS: ApplicationSettings = {
  documents: { NID: "REQUIRED", DRIVING_LICENSE: "REQUIRED", PROFILE_PHOTO: "REQUIRED", CERTIFICATE: "OPTIONAL", TRAINING_QUALIFICATION: "OPTIONAL", EXPERIENCE_CERTIFICATE: "OPTIONAL", OTHER: "OPTIONAL" },
  dateOfBirth: "REQUIRED",
};

export async function readSetting<T extends object>(key: string, defaults: T, db: Tx = prisma): Promise<T> {
  const row = await db.platformSetting.findUnique({ where: { key } });
  return { ...defaults, ...((row?.value as Partial<T> | undefined) ?? {}) };
}

export async function writeSetting(key: string, value: object, db: Tx = prisma) {
  const json = value as Prisma.InputJsonObject;
  await db.platformSetting.upsert({ where: { key }, create: { key, value: json }, update: { value: json } });
}

export const getSettings = () => readSetting("platform", DEFAULT_SETTINGS);

export const saveSettings = (s: PlatformSettings) => writeSetting("platform", s);

export const getPaymentSettings = (db?: Tx) => readSetting("payment", DEFAULT_PAYMENT_SETTINGS, db);

export const savePaymentSettings = (s: PaymentSettings, db?: Tx) => writeSetting("payment", s, db);

export const getMessagingSettings = (db?: Tx) => readSetting("messaging", DEFAULT_MESSAGING_SETTINGS, db);

/** For public pages. Anything that acts on a setting reads the database instead. */
export const getWhatsappLink = () => cached("whatsapp-link", env.cacheTtl, ["PlatformSetting"], async () => (await getMessagingSettings()).whatsappLink);

export const saveMessagingSettings = (s: MessagingSettings) => writeSetting("messaging", s);

export const getApplicationSettings = (db?: Tx) => readSetting("application", DEFAULT_APPLICATION_SETTINGS, db);

export const saveApplicationSettings = (s: ApplicationSettings) => writeSetting("application", s);

// ───────────────────────── Changes by administrators ─────────────────────────

const recordChange = (admin: SessionUser, action: AuditAction, targetId: string, before: object, after: object) =>
  audit({ actorId: admin.id, action, targetType: "PlatformSetting", targetId, metadata: { before, after } as Prisma.InputJsonObject });

export async function updateSettings(admin: SessionUser, input: PlatformSettings) {
  const before = await getSettings();
  await saveSettings(input);
  await recordChange(admin, "SETTINGS_UPDATED", "platform", before, input);
}

export async function updateMessagingSettings(admin: SessionUser, input: MessagingSettings) {
  const before = await getMessagingSettings();
  await saveMessagingSettings(input);
  await recordChange(admin, "MESSAGING_SETTINGS_UPDATED", "messaging", before, input);
}

/** The checklist of documents a trainer application asks for. */
export async function updateApplicationSettings(admin: SessionUser, input: ApplicationSettings) {
  const before = await getApplicationSettings();
  await saveApplicationSettings(input);
  await recordChange(admin, "APPLICATION_CHECKLIST_UPDATED", "application", before, input);
}
