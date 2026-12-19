import { z } from "zod";
import { id, paged, requiredText, text } from "~/shared/validation";

export const reviewSchema = z.object({
  bookingId: id,
  rating: z.number().int().min(1).max(5),
  behaviorRating: z.number().int().min(1).max(5),
  comment: requiredText(10, 1500, "Review"),
});

export const reportReviewSchema = z.object({ reason: z.string().trim().min(5).max(500) });

export const moderateReviewSchema = z.object({ status: z.enum(["VISIBLE", "HIDDEN", "REMOVED"]), note: text(500).optional() });

export const reviewListQuery = z.object({ status: z.enum(["VISIBLE", "HIDDEN", "REMOVED"]).optional(), reported: z.enum(["1"]).optional(), ...paged(20) });
