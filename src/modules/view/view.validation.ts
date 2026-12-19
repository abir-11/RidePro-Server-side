import { z } from "zod";

export const viewQuerySchema = z.record(z.string().max(200));
