import { UnrecoverableError } from "bullmq";
import { Resend } from "resend";
import { env } from "./env";
import { queueEmail } from "./jobs";

/** `secret` marks mail with a sign-in code or activation link: its text is never written to a log. */
export type Mail = { to: string; subject: string; text: string; html?: string; secret?: boolean };

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export type MailContent = {
  title: string;
  lines: string[];
  /** Label and value pairs, for example the details of a booking. */
  facts?: [string, string][];
  code?: string;
  cta?: { label: string; url: string };
  footnote?: string;
  support?: string;
};

/** The one branded layout for every RidePro email. Inline styles and tables, because email clients need them. */
export function brandedHtml(c: MailContent) {
  const font = "font-family:Inter,'Segoe UI',Arial,sans-serif";
  const facts = c.facts?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;background:#f4f7f2;border-radius:14px">${c.facts.map(([k, v]) => `<tr><td style="${font};padding:10px 18px;font-size:13px;color:#68786e;width:38%;vertical-align:top">${escapeHtml(k)}</td><td style="${font};padding:10px 18px 10px 0;font-size:14px;font-weight:600;color:#123f2c">${escapeHtml(v)}</td></tr>`).join("")}</table>`
    : "";
  const code = c.code ? `<p style="${font};margin:24px 0;padding:18px 0;text-align:center;background:#f4f7f2;border-radius:14px;font-size:34px;font-weight:700;letter-spacing:10px;color:#123f2c">${escapeHtml(c.code)}</p>` : "";
  const cta = c.cta ? `<p style="margin:26px 0 8px"><a href="${escapeHtml(encodeURI(c.cta.url))}" style="${font};background:#b4530f;color:#ffffff;padding:14px 26px;border-radius:999px;text-decoration:none;font-weight:600;font-size:15px;display:inline-block">${escapeHtml(c.cta.label)}</a></p>` : "";
  return `<!doctype html><html lang="en"><body style="margin:0;padding:0;background:#eef2ec">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef2ec;padding:28px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:20px;overflow:hidden">
<tr><td style="${font};background:#123f2c;padding:22px 30px;font-size:22px;font-weight:700;color:#ffffff">Ride<span style="color:#f0a04b">Pro</span></td></tr>
<tr><td style="${font};padding:30px;color:#15271d">
<h1 style="${font};margin:0 0 14px;font-size:22px;color:#123f2c">${escapeHtml(c.title)}</h1>
${c.lines.map((l) => `<p style="${font};margin:0 0 12px;font-size:15px;line-height:1.65">${escapeHtml(l)}</p>`).join("")}${code}${facts}${cta}
${c.footnote ? `<p style="${font};margin:18px 0 0;font-size:13px;line-height:1.6;color:#68786e">${escapeHtml(c.footnote)}</p>` : ""}
</td></tr>
<tr><td style="${font};padding:18px 30px;background:#f4f7f2;font-size:12px;line-height:1.7;color:#68786e">${escapeHtml(c.support || `Need help? Write to us at ${env.appUrl}/contact`)}<br>RidePro, Dhaka, Bangladesh</td></tr>
</table></td></tr></table></body></html>`;
}

export function brandedText(c: MailContent) {
  return [c.title, "", ...c.lines, ...(c.code ? ["", c.code] : []), ...(c.facts?.length ? ["", ...c.facts.map(([k, v]) => `${k}: ${v}`)] : []), ...(c.cta ? ["", `${c.cta.label}: ${c.cta.url}`] : []), ...(c.footnote ? ["", c.footnote] : []), "", c.support || `Need help? ${env.appUrl}/contact`, "RidePro, Dhaka, Bangladesh"].join("\n");
}

export const simpleHtml = (title: string, lines: string[], cta?: { label: string; url: string }) => brandedHtml({ title, lines, cta });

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
    else if (process.env.NODE_ENV !== "test") console.info(`[email:dev] not sent (${reason}) to=${mail.to} subject="${mail.subject}"\n${mail.secret ? "[content hidden]" : mail.text}`);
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

export const isTemporaryEmailError = (code: string) => TEMPORARY.includes(code);

/** Queue worker for sendEmailSoon(). Retries temporary problems only; the key stops a retry from sending twice. */
export async function deliverQueuedEmail(mail: Mail, jobId: string) {
  const r = await sendEmail(mail, jobId);
  if (r.status === "failed") throw isTemporaryEmailError(r.code) ? new Error(r.code) : new UnrecoverableError(r.code);
}
