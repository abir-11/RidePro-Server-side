
function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

export const env = {
  /** Public URL of the frontend website, used in email links. */
  get appUrl() {
    return process.env.APP_URL || "http://localhost:3000";
  },
  /** Secret for signing session tokens (HS256). At least 32 characters. */
  get sessionSecret() {
    const s = required("SESSION_SECRET");
    if (s.length < 32) throw new Error("SESSION_SECRET must be at least 32 characters");
    return s;
  },
  /** Origins allowed to make state-changing requests (the frontend). Comma separated. */
  get allowedOrigins() {
    return (process.env.FRONTEND_ORIGIN || "http://localhost:3000").split(",").map((s) => s.trim().replace(/\/$/, "")).filter(Boolean);
  },
  /** Send session cookies with the Secure flag (set true when the site is served over HTTPS). */
  get cookieSecure() {
    return process.env.COOKIE_SECURE === "true";
  },
  get requireEmailVerification() {
    return (process.env.REQUIRE_EMAIL_VERIFICATION ?? "true") !== "false";
  },
  get resendApiKey() {
    return process.env.RESEND_API_KEY || "";
  },
  get emailFrom() {
    return process.env.EMAIL_FROM || "RidePro <no-reply@ridepro.test>";
  },
  /** The only address that gets real email while no custom domain is verified. */
  get emailTestRecipient() {
    return (process.env.EMAIL_TEST_RECIPIENT || "").trim();
  },
  /** Set to "true" only after EMAIL_FROM's domain is verified in Resend. Allows email to everyone. */
  get emailDomainVerified() {
    return process.env.EMAIL_DOMAIN_VERIFIED === "true";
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
  get storageDir() {
    return process.env.STORAGE_DIR || "./storage";
  },
  get maxUploadBytes() {
    return Number(process.env.MAX_UPLOAD_MB || "5") * 1024 * 1024;
  },
};
