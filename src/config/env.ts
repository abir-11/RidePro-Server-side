import { config } from "dotenv";

// Local development reads backend/.env. Real environment variables always win, and automated tests set their own.
if (process.env.NODE_ENV !== "test" && !process.env.VERCEL) config({ quiet: true });

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

export const env = {
  /** Public URL of the frontend website, used in email links. */
  get appUrl() {
    return process.env.APP_URL || "https://rideprod-client-side.vercel.app";
  },
  get port() {
    return Number(process.env.PORT || 4000);
  },
  get host() {
    return process.env.HOST || "127.0.0.1";
  },
  /** Secret for signing session tokens (HS256). At least 32 characters. SESSION_SECRET is its former name. */
  get jwtSecret() {
    const s = process.env.JWT_SECRET || process.env.SESSION_SECRET || required("JWT_SECRET");
    if (s.length < 32) throw new Error("JWT_SECRET must be at least 32 characters");
    return s;
  },
  /** Origins allowed to make state-changing requests (the frontend). Comma separated. */
  get allowedOrigins() {
    return (process.env.FRONTEND_ORIGIN || "https://rideprod-client-side.vercel.app").split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean);
  },
  /** Cookies get the Secure flag in production unless it is switched off on purpose, and always on Vercel. */
  get cookieSecure() {
    if (process.env.VERCEL) return true;
    return process.env.COOKIE_SECURE === "true" || (process.env.NODE_ENV === "production" && process.env.COOKIE_SECURE !== "false");
  },
  /** Only needed when the website and the API share cookies across subdomains. Empty keeps cookies on one host. */
  get cookieDomain() {
    return (process.env.COOKIE_DOMAIN || "").trim();
  },
  /** Shared with the website so its forwarded visitor address can be trusted. */
  get proxySecret() {
    return process.env.PROXY_SECRET || "";
  },
  /** Google sign-in (OAuth 2.0 web client). The secret stays on this server. */
  get google() {
    const base = { clientId: (process.env.GOOGLE_CLIENT_ID || "").trim(), clientSecret: (process.env.GOOGLE_CLIENT_SECRET || "").trim(), authUrl: "https://accounts.google.com/o/oauth2/v2/auth", tokenUrl: "https://oauth2.googleapis.com/token", jwksUrl: "https://www.googleapis.com/oauth2/v3/certs", issuers: ["https://accounts.google.com", "accounts.google.com"] };
    // Automated tests run against a stand-in for Google. Ignored everywhere else.
    const fake = process.env.NODE_ENV === "test" ? process.env.GOOGLE_TEST_PROVIDER : undefined;
    return fake ? { ...base, authUrl: `${fake}/auth`, tokenUrl: `${fake}/token`, jwksUrl: `${fake}/certs`, issuers: [fake] } : base;
  },
  get requireEmailVerification() {
    return (process.env.REQUIRE_EMAIL_VERIFICATION ?? "true") !== "false";
  },
  /** Gmail (or another SMTP server) that sends every email. The password is a Gmail App Password. */
  get email() {
    return {
      user: (process.env.EMAIL_USER || "").trim(),
      // Google shows App Passwords in groups of four letters. The spaces are not part of it.
      pass: (process.env.EMAIL_PASS || "").replace(/\s+/g, ""),
      host: (process.env.EMAIL_HOST || "smtp.gmail.com").trim(),
      port: Number(process.env.EMAIL_PORT || 465),
    };
  },
  get emailConfigured() {
    return !!(this.email.user && this.email.pass);
  },
  /** Protects /api/cron/reminders. */
  get cronSecret() {
    return process.env.CRON_SECRET || "";
  },
  /** Cache, rate limits and background jobs. Optional: everything also works without it, only slower. */
  get redis() {
    const enabled = process.env.REDIS_ENABLED === "true";
    const url = process.env.REDIS_URL || "redis://localhost:6379";
    if (enabled && process.env.NODE_ENV === "production") {
      const u = new URL(url);
      if (!u.password && !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) throw new Error("REDIS_URL must include a password in production");
    }
    return { enabled, url };
  },
  /** Seconds that rarely changing data, such as courses and locations, stays cached. */
  get cacheTtl() {
    const n = Number(process.env.REDIS_DEFAULT_TTL);
    return Number.isFinite(n) && n > 0 ? n : 300;
  },
  /** WhatsApp Business Cloud API. Server-side only; empty means messages wait for a manual send. */
  get whatsapp() {
    return {
      accessToken: process.env.WHATSAPP_ACCESS_TOKEN || "",
      phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || "",
      appSecret: process.env.WHATSAPP_APP_SECRET || "",
      verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || "",
      apiVersion: process.env.WHATSAPP_API_VERSION || "v26.0",
      templatePrefix: process.env.WHATSAPP_TEMPLATE_PREFIX || "ridepro_",
      templateLanguage: process.env.WHATSAPP_TEMPLATE_LANGUAGE || "en",
    };
  },
  /** Bangladesh SMS gateway. Server-side only. */
  get sms() {
    return { provider: (process.env.SMS_PROVIDER || "").toLowerCase(), apiKey: process.env.SMS_API_KEY || "", senderId: process.env.SMS_SENDER_ID || "" };
  },
  /** Serverless hosts freeze once a response is sent, so follow-up work has to finish first. */
  get serverless() {
    return !!process.env.VERCEL;
  },
  /** "database" keeps private files in PostgreSQL, for hosts without a lasting disk such as Vercel. */
  get storageDriver(): "local" | "database" {
    const v = process.env.STORAGE_DRIVER;
    return v === "database" || v === "local" ? v : process.env.VERCEL ? "database" : "local";
  },
  get storageDir() {
    return process.env.STORAGE_DIR || "./storage";
  },
  get maxUploadBytes() {
    return Number(process.env.MAX_UPLOAD_MB || "5") * 1024 * 1024;
  },
};
