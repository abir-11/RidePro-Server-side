-- New enum values live in their own migration: PostgreSQL only lets later transactions use them.
ALTER TYPE "BookingStatus" ADD VALUE 'TRAINER_ASSIGNED' AFTER 'PENDING';
ALTER TYPE "NotificationType" ADD VALUE 'TRAINER_ASSIGNED' AFTER 'BOOKING_REQUEST';
ALTER TYPE "NotificationType" ADD VALUE 'PAYMENT_SUBMITTED' AFTER 'PAYMENT_UPDATE';

-- Payment statuses are renamed in place, so every existing payment keeps its meaning.
ALTER TYPE "PaymentStatus" RENAME VALUE 'PENDING' TO 'UNPAID';
ALTER TYPE "PaymentStatus" RENAME VALUE 'PAID' TO 'VERIFIED';
ALTER TYPE "PaymentStatus" RENAME VALUE 'FAILED' TO 'REJECTED';
ALTER TYPE "PaymentStatus" ADD VALUE 'PAYMENT_SUBMITTED' AFTER 'UNPAID';
