import { z } from "zod";
import { id } from "~/shared/validation";

export const chatMessageSchema = z.object({ body: z.string().trim().min(1, "Write a message").max(2000, "Keep messages under 2000 characters") });

export const openConversationSchema = z.object({ bookingId: id });

export const conversationStateSchema = z.object({ closed: z.boolean() });
