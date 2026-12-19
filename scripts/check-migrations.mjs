// Runs at the end of `npm run vercel-build`. A production release whose database is behind the code
// answers every affected page with a 500, so the build stops here and the previous release stays live.
// It only reads the database. To update it: npm run db:deploy
import { spawnSync } from "node:child_process";

if (process.env.VERCEL_ENV !== "production") {
  console.log("migrations: not a production build, not checked");
} else {
  const r = spawnSync("npx prisma migrate status", { shell: true, encoding: "utf8" });
  if (r.status !== 0) {
    console.error(r.stdout, r.stderr);
    console.error("\nThe production database does not match this code. Run `npm run db:deploy` against it, then deploy again.");
    process.exit(1);
  }
  console.log("migrations: the production database is up to date");
}
