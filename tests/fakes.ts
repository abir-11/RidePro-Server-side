import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { simpleParser } from "mailparser";
import { SMTPServer } from "smtp-server";
import { closeMailer } from "~/config/mailer";

export type SentMail = { to: string; from: string; subject: string; text: string; html: string; id: string };

/**
 * Stand-ins for Google and Gmail on local ports, so sign-in and email run end to end without
 * touching either service. The API only accepts GOOGLE_TEST_PROVIDER while NODE_ENV is "test".
 */
export async function startFakes() {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test", alg: "RS256", use: "sig" };
  const codes = new Map<string, { claims: Record<string, unknown>; challenge: string; redirectUri: string }>();
  const mails: SentMail[] = [];
  const state = { mailDown: false, base: "", lastToken: {} as Record<string, string> };

  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", async () => {
      const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
      const url = new URL(req.url!, state.base);
      if (url.pathname === "/certs") return json(200, { keys: [jwk] });
      if (url.pathname === "/token") {
        const b = Object.fromEntries(new URLSearchParams(raw));
        state.lastToken = b;
        const c = codes.get(b.code!);
        codes.delete(b.code!); // codes work once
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

  const smtp = new SMTPServer({
    allowInsecureAuth: true,
    disabledCommands: ["STARTTLS"],
    onAuth: (auth, _session, done) => (auth.username === process.env.EMAIL_USER && auth.password === "app-password" ? done(null, { user: auth.username }) : done(new Error("Invalid login"))),
    onData(stream, _session, done) {
      simpleParser(stream).then((m) => {
        if (state.mailDown) return done(Object.assign(new Error("Fake outage"), { responseCode: 451 }));
        mails.push({ to: [m.to].flat()[0]?.text ?? "", from: m.from?.text ?? "", subject: m.subject ?? "", text: m.text ?? "", html: m.html || "", id: m.messageId ?? "" });
        done();
      }, done);
    },
  });
  smtp.on("error", () => {});
  await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", () => r()));

  Object.assign(process.env, {
    GOOGLE_CLIENT_ID: "test-client", GOOGLE_CLIENT_SECRET: "test-secret", GOOGLE_TEST_PROVIDER: state.base,
    // Google shows App Passwords with spaces. They must not matter.
    EMAIL_USER: "ridepro@mail.test", EMAIL_PASS: "app-pass word", EMAIL_HOST: "127.0.0.1", EMAIL_PORT: String((smtp.server.address() as AddressInfo).port),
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
    async stop() {
      closeMailer();
      await Promise.all([new Promise<void>((r) => server.close(() => r())), new Promise<void>((r) => smtp.close(() => r()))]);
    },
  };
}
