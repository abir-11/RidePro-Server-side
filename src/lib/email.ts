import { UnrecoverableError } from "bullmq";
import { Resend } from "resend";
import { env } from "./env";
import { queueEmail } from "./jobs";

export type Mail = { to: string; subject: string; text: string; html?: string };

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export function simpleHtml(title: string, lines: string[], cta?: { label: string; url: string }) {
  return `<div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:auto;padding:24px;color:#15271d">
  <h2 style="color:#123f2c">${escapeHtml(title)}</h2>
  ${lines.map((l) => `<p style="line-height:1.6">${escapeHtml(l)}</p>`).join("")}
  ${cta ? `<p><a href="${encodeURI(cta.url)}" style="background:#123f2c;color:#fff;padding:12px 20px;border-radius:999px;text-decoration:none;display:inline-block">${escapeHtml(cta.label)}</a></p>` : ""}
  <p style="color:#68786e;font-size:12px">RidePro · Dhaka, Bangladesh</p></div>`;
}

export type EmailResult =
  /** The provider accepted the message. This does not mean it was delivered. */
  | { status: "accepted"; id: string }
  /** Not handed to the provider, on purpose. */
  | { status: "skipped"; reason: string }
  | { status: "failed"; code: string; error: string };

const sameAddress = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Why this recipient must not get a real email right now, or null if sending is allowed. */
function blockedReason(to: string): string | null {
  if (!env.resendApiKey) return "RESEND_API_KEY is not set";
  // resend.dev is Resend's shared testing domain, so it always counts as unverified.
  if (env.emailDomainVerified && !/@resend\.dev>?\s*$/i.test(env.emailFrom)) return null;
  if (process.env.NODE_ENV === "production") return "production email is disabled until a custom domain is verified";
  if (!env.emailTestRecipient) return "EMAIL_TEST_RECIPIENT is not set";
  return sameAddress(to, env.emailTestRecipient) ? null : "only EMAIL_TEST_RECIPIENT can receive email until a custom domain is verified";
}

/**
 * Sends email through Resend. Until a custom domain is verified, only
 * EMAIL_TEST_RECIPIENT gets real email; other messages are written to the server
 * log (development) or dropped (production). Failures are logged and returned,
 * and never break the calling request.
 */
export async function sendEmail(mail: Mail, idempotencyKey?: string): Promise<EmailResult> {
  const reason = blockedReason(mail.to);
  if (reason) {
    // Bodies contain sign-in and reset links, so they are never logged in production.
    if (process.env.NODE_ENV === "production") console.warn(`[email] not sent: ${reason}`);
    else if (process.env.NODE_ENV !== "test") console.info(`[email:dev] not sent (${reason}) to=${mail.to} subject="${mail.subject}"\n${mail.text}`);
    return { status: "skipped", reason };
  }
  const fail = (code: string, message: string): EmailResult => {
    const error = message.replaceAll(env.resendApiKey, "[redacted]");
    console.error(`[email] send failed (${code}): ${error}`);
    return { status: "failed", code, error };
  };
  try {
    const resend = new Resend(env.resendApiKey);
    // The SDK reports provider rejections in `error` instead of throwing.
    const { data, error } = await resend.emails.send({ from: env.emailFrom, to: mail.to, subject: mail.subject, text: mail.text, html: mail.html }, idempotencyKey ? { idempotencyKey } : undefined);
    if (error) return fail(error.name, error.message);
    return { status: "accepted", id: data.id };
  } catch (err) {
    return fail("unexpected_error", (err as Error).message);
  }
}

/** Sends in the background, so nobody waits for the email provider. Sends directly when the queue is unavailable. */
export async function sendEmailSoon(mail: Mail) {
  if (!(await queueEmail(mail))) await sendEmail(mail);
}

const TEMPORARY = ["rate_limit_exceeded", "application_error", "internal_server_error", "concurrent_idempotent_requests", "unexpected_error"];

/** Queue worker for sendEmailSoon(). Retries temporary problems only; the key stops a retry from sending twice. */
export async function deliverQueuedEmail(mail: Mail, jobId: string) {
  const r = await sendEmail(mail, jobId);
  if (r.status === "failed") throw TEMPORARY.includes(r.code) ? new Error(r.code) : new UnrecoverableError(r.code);
}
