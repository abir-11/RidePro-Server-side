import { z } from "zod";
import { id, paged, requiredText } from "~/shared/validation";

export const announcementSchema = z
  .object({
    title: requiredText(3, 120, "Title"),
    body: requiredText(5, 2000, "Message"),
    audience: z.enum(["ALL", "USERS", "TRAINERS", "SPECIFIC"]),
    recipientEmails: z.array(z.string().trim().toLowerCase().email()).max(200).optional(),
  })
  .refine((d) => d.audience !== "SPECIFIC" || (d.recipientEmails?.length ?? 0) > 0, {
    message: "Add at least one recipient email",
    path: ["recipientEmails"],
  });

const ids = z.object({ ids: z.array(id).min(1).max(100) });

export const markReadSchema = z.union([z.object({ all: z.literal(true) }), ids]);

export const deleteNotificationsSchema = z.union([z.object({ read: z.literal(true) }), ids]);

export const notificationListQuery = z.object({ ...paged(10, 50), unread: z.enum(["1", "0"]).optional() });
