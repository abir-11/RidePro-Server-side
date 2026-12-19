import { mkdtempSync } from "fs";
import os from "os";
import path from "path";

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || "postgresql://ridepro:ridepro@localhost:5432/ridepro_test?schema=public";
process.env.JWT_SECRET = "test-secret-that-is-long-enough-for-hs256-signing";
process.env.FRONTEND_ORIGIN = "https://rideprod-client-side.vercel.app";
process.env.REQUIRE_EMAIL_VERIFICATION = "true";
// Prisma Client reads .env too, so these are always set here: a test must never send real email.
process.env.EMAIL_USER = "";
process.env.EMAIL_PASS = "";
process.env.EMAIL_HOST = "127.0.0.1";
// Set TEST_REDIS_URL to run the whole suite with the cache switched on.
process.env.REDIS_ENABLED = process.env.TEST_REDIS_URL ? "true" : "false";
process.env.REDIS_URL = process.env.TEST_REDIS_URL || "";
process.env.STORAGE_DIR = process.env.STORAGE_DIR_TEST || mkdtempSync(path.join(os.tmpdir(), "ridepro-test-"));
(process.env as Record<string, string>).NODE_ENV = "test";
