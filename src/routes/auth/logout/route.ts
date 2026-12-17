import { handler, ok } from "~/lib/api";
import { clearedSessionCookie } from "~/lib/auth";

export const POST = handler(async () => ok({ signedOut: true }, undefined, 200, { "Set-Cookie": clearedSessionCookie() }));
