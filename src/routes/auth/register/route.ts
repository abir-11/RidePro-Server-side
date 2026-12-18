import { handler } from "~/lib/api";
import { forbidden } from "~/lib/errors";

/** Email and password registration is closed. New accounts come from Google sign-in only. */
export const POST = handler(async () => {
  throw forbidden("Email and password registration is closed. Use Continue with Google.");
});
