import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { env } from "~/lib/env";
import { buildCookie, readCookie, readPayload, signPayload } from "~/lib/auth";

/**
 * Google sign-in: OAuth 2.0 authorization code flow with PKCE, state and nonce.
 * The browser only carries an opaque code. This server exchanges it and verifies the ID token itself.
 */
const OAUTH_COOKIE = "rp_oauth";
const OAUTH_SECONDS = 600;
const CALLBACK = "/api/auth/google/callback";

export type GoogleIdentity = { googleId: string; email: string; name: string; pictureUrl: string | null };

export type SignInError = "not_configured" | "cancelled" | "expired" | "google" | "unverified" | "suspended" | "closed" | "linked" | "email" | "rate";
export class SignInFailure extends Error {
  constructor(readonly reason: SignInError) {
    super(`Sign-in failed: ${reason}`);
  }
}

export const googleConfigured = () => !!(env.google.clientId && env.google.clientSecret);

/** Only paths on this website, so nobody can be sent to another site after signing in. */
export function safeNextPath(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 300 || !/^\/(?![/\\])[\w\-./?=&%~+,:]*$/.test(v) || v.startsWith("/api")) return null;
  return v;
}

/** The website address this request came through. Only known addresses count; local ones only outside production. */
export function websiteOrigin(req: Request) {
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0]!.trim();
  const known = env.allowedOrigins.find((o) => new URL(o).host === host);
  if (known) return known;
  if (process.env.NODE_ENV !== "production" && /^(localhost|127\.0\.0\.1):\d+$/.test(host)) return `http://${host}`;
  return env.appUrl.replace(/\/$/, "");
}

const random = () => randomBytes(32).toString("base64url");

/** The address to send the browser to, and the cookie that ties the answer to this browser. */
export async function beginGoogleSignIn(req: Request, next: string | null) {
  if (!googleConfigured()) throw new SignInFailure("not_configured");
  const state = random(), nonce = random(), verifier = random();
  const url = new URL(env.google.authUrl);
  url.search = new URLSearchParams({
    client_id: env.google.clientId,
    redirect_uri: websiteOrigin(req) + CALLBACK,
    response_type: "code",
    scope: "openid email profile",
    state,
    nonce,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  const cookie = buildCookie(OAUTH_COOKIE, await signPayload("oauth", { state, nonce, verifier, next }, OAUTH_SECONDS), OAUTH_SECONDS, "/api/auth/google");
  return { url: url.toString(), cookie };
}

export const clearedOauthCookie = () => buildCookie(OAUTH_COOKIE, "", 0, "/api/auth/google");

let jwks: { url: string; keys: ReturnType<typeof createRemoteJWKSet> } | undefined;
function googleKeys() {
  const url = env.google.jwksUrl;
  if (jwks?.url !== url) jwks = { url, keys: createRemoteJWKSet(new URL(url)) };
  return jwks.keys;
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Checks Google's answer and returns the identity Google confirmed. */
export async function finishGoogleSignIn(req: Request): Promise<{ identity: GoogleIdentity; next: string | null }> {
  if (!googleConfigured()) throw new SignInFailure("not_configured");
  const q = new URL(req.url).searchParams;
  if (q.get("error")) throw new SignInFailure("cancelled");
  const saved = await readPayload("oauth", readCookie(req.headers.get("cookie"), OAUTH_COOKIE));
  const code = q.get("code"), state = q.get("state");
  if (!saved || !code || !state || !same(state, String(saved.state))) throw new SignInFailure("expired");

  let idToken: string | undefined;
  try {
    const res = await fetch(env.google.tokenUrl, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: env.google.clientId, client_secret: env.google.clientSecret, redirect_uri: websiteOrigin(req) + CALLBACK, grant_type: "authorization_code", code_verifier: String(saved.verifier) }),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json()) as { id_token?: string; error?: string };
    // Only Google's short error code, never the request, which holds the client secret.
    if (!res.ok) console.error(`[google] token exchange failed: ${res.status} ${json.error ?? ""}`);
    else idToken = json.id_token;
  } catch (e) {
    console.error("[google] token exchange failed:", (e as Error).name);
  }
  if (!idToken) throw new SignInFailure("google");

  let claims: Record<string, unknown>;
  try {
    claims = (await jwtVerify(idToken, googleKeys(), { algorithms: ["RS256"], issuer: env.google.issuers, audience: env.google.clientId })).payload;
  } catch (e) {
    console.error("[google] ID token rejected:", (e as Error).name);
    throw new SignInFailure("google");
  }
  if (typeof claims.nonce !== "string" || !same(claims.nonce, String(saved.nonce)) || typeof claims.sub !== "string") throw new SignInFailure("google");
  if (typeof claims.email !== "string" || claims.email_verified !== true) throw new SignInFailure("unverified");
  const email = claims.email.trim().toLowerCase();
  const name = (typeof claims.name === "string" && claims.name.trim()) || email.split("@")[0]!;
  return {
    identity: { googleId: claims.sub, email, name: name.slice(0, 80), pictureUrl: typeof claims.picture === "string" ? claims.picture.slice(0, 500) : null },
    next: safeNextPath(saved.next),
  };
}
