import { z } from "zod";

export const messageActionSchema = z.object({ action: z.enum(["retry", "mark-sent"]) });
