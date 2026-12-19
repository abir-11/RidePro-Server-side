import type { Prisma } from "@prisma/client";
import { prisma, type Tx } from "~/config/database";

export type AuditAction =
  | "TRAINER_APPLICATION_APPROVED"
  | "TRAINER_APPLICATION_REJECTED"
  | "TRAINER_APPLICATION_RESUBMISSION"
  | "TRAINER_APPLICATION_UNDER_REVIEW"
  | "TRAINER_APPLICATION_NOTE"
  | "DOCUMENT_VERIFIED"
  | "DOCUMENT_REJECTED"
  | "DOCUMENT_VIEWED"
  | "USER_SUSPENDED"
  | "USER_ACTIVATED"
  | "TRAINER_SUSPENDED"
  | "TRAINER_REINSTATED"
  | "TRAINER_LICENSE_VERIFIED"
  | "BOOKING_INTERVENTION"
  | "BOOKING_TRAINER_ASSIGNED"
  | "BOOKING_TRAINER_CHANGED"
  | "BOOKING_TRAINER_UNASSIGNED"
  | "BOOKING_CONFIRMED"
  | "BOOKING_REJECTED"
  | "PAYMENT_SUBMITTED"
  | "PAYMENT_VERIFIED"
  | "PAYMENT_REJECTED"
  | "PAYMENT_SETTINGS_UPDATED"
  | "PAYMENT_QR_REPLACED"
  | "MESSAGING_SETTINGS_UPDATED"
  | "MESSAGE_RETRIED"
  | "MESSAGE_SENT_MANUALLY"
  | "PAYMENT_STATUS_CHANGED"
  | "PAYOUT_STATUS_CHANGED"
  | "COURSE_CREATED"
  | "COURSE_UPDATED"
  | "COURSE_ARCHIVED"
  | "CATEGORY_CHANGED"
  | "LOCATION_CHANGED"
  | "REVIEW_MODERATED"
  | "ANNOUNCEMENT_SENT"
  | "ANNOUNCEMENT_DELETED"
  | "SETTINGS_UPDATED"
  | "AVAILABILITY_ADMIN_CHANGED"
  | "CONTACT_MESSAGE_HANDLED"
  | "CONTACT_MESSAGE_DELETED"
  | "USER_CREATED"
  | "USER_UPDATED"
  | "USER_DELETED"
  | "USER_RESTORED"
  | "USER_MODERATOR_CHANGED"
  | "TRAINER_CREATED"
  | "TRAINER_UPDATED"
  | "TRAINER_ACTIVATION_SENT"
  | "CATEGORY_DELETED"
  | "BIKE_CREATED"
  | "BIKE_UPDATED"
  | "BIKE_DELETED"
  | "BIKE_RESTORED"
  | "BOOKING_BIKE_CHANGED"
  | "CONVERSATION_VIEWED"
  | "CONVERSATION_CLOSED"
  | "CONVERSATION_REOPENED"
  | "CHAT_MESSAGE_REMOVED"
  | "CONTENT_UPDATED"
  | "APPLICATION_CHECKLIST_UPDATED"
  | "DATA_EXPORTED"
  | "EMAIL_RETRIED";

export async function audit(
  entry: {
    actorId: string | null;
    action: AuditAction;
    targetType: string;
    targetId?: string | null;
    metadata?: Prisma.InputJsonValue;
    ipAddress?: string | null;
  },
  db: Tx = prisma,
) {
  await db.auditLog.create({
    data: {
      actorId: entry.actorId,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId ?? null,
      metadata: entry.metadata,
      ipAddress: entry.ipAddress ?? null,
    },
  });
}
