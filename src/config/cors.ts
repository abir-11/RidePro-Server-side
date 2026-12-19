import cors from "cors";
import { env } from "./env";

/**
 * Only the website (FRONTEND_ORIGIN) may read answers from a browser on another origin, with cookies.
 * Other origins get no CORS headers at all, so their browsers block the response.
 */
export const corsPolicy = cors({
  origin: (origin, done) => done(null, !!origin && env.allowedOrigins.includes(origin)),
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  allowedHeaders: ["Content-Type", "Accept"],
  maxAge: 600,
});
