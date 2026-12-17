import type { Prisma } from "@prisma/client";
import { prisma, type Tx } from "~/lib/prisma";
import { cached } from "~/lib/cache";
import { env } from "~/lib/env";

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

async function read<T extends object>(key: string, defaults: T, db: Tx = prisma): Promise<T> {
  const row = await db.platformSetting.findUnique({ where: { key } });
  return { ...defaults, ...((row?.value as Partial<T> | undefined) ?? {}) };
}

async function write(key: string, value: object, db: Tx = prisma) {
  const json = value as Prisma.InputJsonObject;
  await db.platformSetting.upsert({ where: { key }, create: { key, value: json }, update: { value: json } });
}

export const getSettings = () => read("platform", DEFAULT_SETTINGS);
export const saveSettings = (s: PlatformSettings) => write("platform", s);
export const getPaymentSettings = (db?: Tx) => read("payment", DEFAULT_PAYMENT_SETTINGS, db);
export const savePaymentSettings = (s: PaymentSettings, db?: Tx) => write("payment", s, db);
export const getMessagingSettings = (db?: Tx) => read("messaging", DEFAULT_MESSAGING_SETTINGS, db);
/** For public pages. Anything that acts on a setting reads the database instead. */
export const getWhatsappLink = () => cached("whatsapp-link", env.cacheTtl, ["PlatformSetting"], async () => (await getMessagingSettings()).whatsappLink);
export const saveMessagingSettings = (s: MessagingSettings) => write("messaging", s);
