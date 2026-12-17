-- CreateEnum
CREATE TYPE "SubmissionStatus" AS ENUM ('SUBMITTED', 'VERIFIED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AssignmentAction" AS ENUM ('ASSIGNED', 'CHANGED', 'UNASSIGNED');

-- CreateEnum
CREATE TYPE "MessageChannel" AS ENUM ('WHATSAPP', 'SMS');

-- CreateEnum
CREATE TYPE "MessageStatus" AS ENUM ('NOT_CONFIGURED', 'QUEUED', 'SENDING', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'SENT_MANUALLY');

-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "assignedAt" TIMESTAMP(3),
ADD COLUMN     "contactPhone" TEXT,
ADD COLUMN     "messagingConsent" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "sessionsDone" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "sessionsTotal" INTEGER NOT NULL DEFAULT 1,
ALTER COLUMN "trainerId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "Course" ADD COLUMN     "imageKey" TEXT,
ADD COLUMN     "isFeatured" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "price" DECIMAL(10,2),
ADD COLUMN     "sortOrder" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "BookingAssignment" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "trainerId" TEXT NOT NULL,
    "action" "AssignmentAction" NOT NULL,
    "assignedById" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SessionLog" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "startAt" TIMESTAMPTZ(3) NOT NULL,
    "endAt" TIMESTAMPTZ(3) NOT NULL,
    "feedback" TEXT,
    "progressScore" INTEGER,
    "loggedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SessionLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PaymentSubmission" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "submittedById" TEXT NOT NULL,
    "method" "PaymentMethod" NOT NULL DEFAULT 'BKASH',
    "channel" TEXT NOT NULL DEFAULT 'MANUAL',
    "transactionId" TEXT NOT NULL,
    "senderNumber" TEXT NOT NULL,
    "reference" TEXT,
    "amount" DECIMAL(10,2) NOT NULL,
    "status" "SubmissionStatus" NOT NULL DEFAULT 'SUBMITTED',
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PaymentSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MessageDelivery" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT,
    "channel" "MessageChannel" NOT NULL,
    "event" TEXT NOT NULL,
    "toPhone" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "params" TEXT[],
    "status" "MessageStatus" NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "providerMessageId" TEXT,
    "lastError" TEXT,
    "sentAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MessageDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BookingAssignment_bookingId_createdAt_idx" ON "BookingAssignment"("bookingId", "createdAt");

-- CreateIndex
CREATE INDEX "BookingAssignment_trainerId_idx" ON "BookingAssignment"("trainerId");

-- CreateIndex
CREATE UNIQUE INDEX "SessionLog_bookingId_number_key" ON "SessionLog"("bookingId", "number");

-- CreateIndex
CREATE UNIQUE INDEX "SessionLog_bookingId_startAt_key" ON "SessionLog"("bookingId", "startAt");

-- CreateIndex
CREATE INDEX "PaymentSubmission_paymentId_createdAt_idx" ON "PaymentSubmission"("paymentId", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentSubmission_status_createdAt_idx" ON "PaymentSubmission"("status", "createdAt");

-- CreateIndex
CREATE INDEX "PaymentSubmission_transactionId_idx" ON "PaymentSubmission"("transactionId");

-- CreateIndex
CREATE UNIQUE INDEX "MessageDelivery_providerMessageId_key" ON "MessageDelivery"("providerMessageId");

-- CreateIndex
CREATE INDEX "MessageDelivery_status_nextAttemptAt_idx" ON "MessageDelivery"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "MessageDelivery_bookingId_idx" ON "MessageDelivery"("bookingId");

-- CreateIndex
CREATE INDEX "MessageDelivery_createdAt_idx" ON "MessageDelivery"("createdAt");

-- AddForeignKey
ALTER TABLE "BookingAssignment" ADD CONSTRAINT "BookingAssignment_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingAssignment" ADD CONSTRAINT "BookingAssignment_trainerId_fkey" FOREIGN KEY ("trainerId") REFERENCES "TrainerProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BookingAssignment" ADD CONSTRAINT "BookingAssignment_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionLog" ADD CONSTRAINT "SessionLog_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SessionLog" ADD CONSTRAINT "SessionLog_loggedById_fkey" FOREIGN KEY ("loggedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentSubmission" ADD CONSTRAINT "PaymentSubmission_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentSubmission" ADD CONSTRAINT "PaymentSubmission_submittedById_fkey" FOREIGN KEY ("submittedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PaymentSubmission" ADD CONSTRAINT "PaymentSubmission_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MessageDelivery" ADD CONSTRAINT "MessageDelivery_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;



-- ───────────── Existing data ─────────────
-- Package prices: existing courses start from their lowest per-session price × sessions.
UPDATE "Course" SET "price" = "minPricePerSession" * "totalSessions";
UPDATE "Course" SET "price" = 2000, "isFeatured" = true, "sortOrder" = 1,
  "highlights" = ARRAY['5 Practical Sessions', 'Road Safety Essentials', 'Professional Guidance', 'Beginner-Friendly Training']
  WHERE "slug" = 'bike-training' AND "totalSessions" = 5;
UPDATE "Course" SET "price" = 2500, "isFeatured" = true, "sortOrder" = 2,
  "highlights" = ARRAY['7 Progressive Sessions', 'Balance Training Included', 'Beginner-Friendly Guidance', 'Practical Road Training']
  WHERE "slug" = 'bike-training-for-beginners' AND "totalSessions" = 7;
UPDATE "Course" SET "price" = 1500, "isFeatured" = true, "sortOrder" = 3,
  "highlights" = ARRAY['4 Practical Sessions', 'Cycle Provided', 'Balance and Control', 'Safety Guidance']
  WHERE "slug" = 'cycle-training' AND "totalSessions" = 4;
ALTER TABLE "Course" ALTER COLUMN "price" SET NOT NULL;
ALTER TABLE "Course" ADD CONSTRAINT "course_price_positive" CHECK ("price" >= 0);

-- Older bookings were single sessions.
UPDATE "Booking" SET "sessionsDone" = 1 WHERE "status" = 'COMPLETED';
-- Requests that already name a trainer wait for an admin to confirm or change that trainer.
UPDATE "Booking" SET "status" = 'TRAINER_ASSIGNED' WHERE "status" = 'PENDING' AND "trainerId" IS NOT NULL;
-- Every open booking has a payment record the student can pay against.
INSERT INTO "Payment" ("id", "bookingId", "amount", "platformFee", "trainerAmount", "updatedAt")
SELECT replace(gen_random_uuid()::text, '-', ''), b."id", b."price", round(b."price" * 0.1, 2), b."price" - round(b."price" * 0.1, 2), now()
FROM "Booking" b LEFT JOIN "Payment" p ON p."bookingId" = b."id"
WHERE p."id" IS NULL AND b."status" IN ('PENDING', 'TRAINER_ASSIGNED', 'CONFIRMED');

-- ───────────── Integrity constraints not expressible in Prisma ─────────────
-- One trainer can never hold two overlapping active bookings (requests without a trainer do not count).
ALTER TABLE "Booking" DROP CONSTRAINT "booking_no_overlap";
ALTER TABLE "Booking"
  ADD CONSTRAINT "booking_no_overlap"
  EXCLUDE USING gist ("trainerId" WITH =, tstzrange("startAt", "endAt", '[)') WITH &&)
  WHERE ("status" IN ('PENDING', 'TRAINER_ASSIGNED', 'CONFIRMED'));
-- One student can never hold two overlapping active bookings.
ALTER TABLE "Booking"
  ADD CONSTRAINT "booking_student_no_overlap"
  EXCLUDE USING gist ("userId" WITH =, tstzrange("startAt", "endAt", '[)') WITH &&)
  WHERE ("status" IN ('PENDING', 'TRAINER_ASSIGNED', 'CONFIRMED'));
-- The status and the trainer always agree.
ALTER TABLE "Booking" ADD CONSTRAINT "booking_trainer_matches_status" CHECK (
  ("status" <> 'PENDING' OR "trainerId" IS NULL)
  AND ("status" NOT IN ('TRAINER_ASSIGNED', 'CONFIRMED', 'COMPLETED') OR "trainerId" IS NOT NULL)
);
ALTER TABLE "Booking" ADD CONSTRAINT "booking_sessions_range" CHECK ("sessionsTotal" >= 1 AND "sessionsDone" BETWEEN 0 AND "sessionsTotal");

-- A bKash transaction ID can back only one payment. A rejected one may be corrected and sent again.
CREATE UNIQUE INDEX "payment_submission_live_trx" ON "PaymentSubmission" ("transactionId") WHERE "status" IN ('SUBMITTED', 'VERIFIED');
CREATE UNIQUE INDEX "payment_submission_one_open" ON "PaymentSubmission" ("paymentId") WHERE "status" = 'SUBMITTED';
