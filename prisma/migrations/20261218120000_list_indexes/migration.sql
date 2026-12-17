-- Indexes for lists sorted by date, monthly revenue and a student's own reviews.
-- Only adds indexes: no data or columns change.
CREATE INDEX "Booking_startAt_idx" ON "Booking"("startAt");
CREATE INDEX "Booking_createdAt_idx" ON "Booking"("createdAt");
CREATE INDEX "Payment_status_paidAt_idx" ON "Payment"("status", "paidAt");
CREATE INDEX "Payment_createdAt_idx" ON "Payment"("createdAt");
CREATE INDEX "Review_userId_idx" ON "Review"("userId");
