import { execSync } from "child_process";

/**
 * Applies pending migrations to the dedicated test database (non-destructive).
 * Each test file truncates its own tables via resetDb() in tests/helpers.ts.
 */
export default function setup() {
  const url = process.env.TEST_DATABASE_URL || "postgresql://ridepro:ridepro@localhost:5432/ridepro_test?schema=public";
  if (!/_test\b|test/.test(new URL(url).pathname)) throw new Error("TEST_DATABASE_URL must point to a database whose name contains 'test'.");
  process.env.DATABASE_URL = url;
  execSync("npx prisma migrate deploy", { stdio: "inherit", env: { ...process.env, DATABASE_URL: url } });
}
