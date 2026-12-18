import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

export type SentMail = { to: string; subject: string; text: string; html: string; key?: string };

/**
 * Stand-ins for Google and Resend on a local port, so sign-in and email run end to end without
 * touching either service. The API only accepts GOOGLE_TEST_PROVIDER while NODE_ENV is "test".
 */
export async function startFakes() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256", use: "sig" };
  const codes = new Map<string, { claims: Record<string, unknown>; challenge: string; redirectUri: string }>();
  const mails: SentMail[] = [];
  const state = { mailStatus: 200, base: "", lastToken: {} as Record<string, string> };

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", async () => {
      const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      const url = new URL(req.url!, state.base);
      if (url.pathname === "/certs") return json(200, { keys: [jwk] });
      if (url.pathname === "/emails") {
        if (state.mailStatus !== 200) return json(state.mailStatus, { name: "application_error", message: "Fake outage" });
        const m = JSON.parse(raw) as SentMail;
        const key = req.headers["idempotency-key"] as string | undefined;
        if (!key || !mails.some((x) => x.key === key)) mails.push({ ...m, to: String(m.to), key });
        return json(200, { id: `mail-${mails.length}` });
      }
      if (url.pathname === "/token") {
        const b = Object.fromEntries(new URLSearchParams(raw));
        state.lastToken = b;
        const c = codes.get(b.code!);
        codes.delete(b.code!); // codes work once
        const { createHash } = await import("node:crypto");
        const verifier = createHash("sha256").update(b.code_verifier ?? "").digest("base64url");
        if (!c || b.client_secret !== process.env.GOOGLE_CLIENT_SECRET || c.redirectUri !== b.redirect_uri || c.challenge !== verifier) return json(400, { error: "invalid_grant" });
        const { iss, aud, exp, ...claims } = c.claims;
        const jwt = await new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "test" }).setIssuer(String(iss ?? state.base)).setAudience(String(aud ?? process.env.GOOGLE_CLIENT_ID)).setIssuedAt().setExpirationTime((exp as string) ?? "5m").sign(privateKey);
        return json(200, { id_token: jwt, access_token: "unused" });
      }
      json(404, {});
    });
  }).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  state.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  Object.assign(process.env, {
    GOOGLE_CLIENT_ID: "test-client", GOOGLE_CLIENT_SECRET: "test-secret", GOOGLE_TEST_PROVIDER: state.base,
    RESEND_API_KEY: "re_test", RESEND_BASE_URL: state.base, EMAIL_FROM: "RidePro <hello@ridepro.example>", EMAIL_DOMAIN_VERIFIED: "true",
  });

  return {
    state,
    mails,
    codeFor: (email: string) => /\b(\d{6})\b/.exec([...mails].reverse().find((m) => m.to === email && /verification code/.test(m.subject))?.text ?? "")?.[1],
    /** What Google does after the person picks an account: a one-time code for the saved request. */
    approve(authUrl: string, claims: Record<string, unknown>) {
      const q = new URL(authUrl).searchParams;
      const code = `code-${Math.random().toString(36).slice(2)}`;
      codes.set(code, { claims: { nonce: q.get("nonce"), email_verified: true, ...claims }, challenge: q.get("code_challenge")!, redirectUri: q.get("redirect_uri")! });
      return `/api/auth/google/callback?code=${code}&state=${encodeURIComponent(q.get("state")!)}`;
    },
    stop: () => new Promise<void>((r) => server.close(() => r())),
  };
}
