/**
 * Development only: sends one real email to EMAIL_TEST_RECIPIENT and reports what
 * Resend says happened to it. Run with: npm run email:test
 */
import { Resend } from "resend";
import { sendEmail } from "../src/lib/email";
import { env } from "../src/lib/env";

const FINAL_EVENTS = ["delivered", "bounced", "complained", "failed", "suppressed", "opened", "clicked"];

function testHtml(sentAt: string) {
  return `<!doctype html>
<html lang="en"><body style="margin:0;background:#f3f6f1;font-family:Inter,Arial,sans-serif;color:#15271d">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 16px"><tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden">
    <tr><td style="background:#123f2c;padding:24px 32px;color:#ffffff;font-size:22px;font-weight:700">RidePro</td></tr>
    <tr><td style="padding:32px">
      <h1 style="margin:0 0 16px;font-size:22px;color:#123f2c">Your test email arrived</h1>
      <p style="margin:0 0 16px;line-height:1.6">If you can read this in your inbox, RidePro can send email through Resend from your development machine.</p>
      <p style="margin:0;line-height:1.6">Sent: ${sentAt}</p>
    </td></tr>
    <tr><td style="padding:20px 32px;border-top:1px solid #e3e9e1;color:#68786e;font-size:12px">RidePro &middot; Dhaka, Bangladesh<br>Development test. No action is needed.</td></tr>
  </table>
</td></tr></table></body></html>`;
}

/** Polls Resend for up to 30 seconds. Returns the last event, or why it could not be read. */
async function checkDelivery(id: string): Promise<{ event?: string; error?: string }> {
  const resend = new Resend(env.resendApiKey);
  let event: string | undefined;
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const { data, error } = await resend.emails.get(id);
    if (error) return { event, error: `${error.name}: ${error.message}` };
    event = data.last_event;
    if (FINAL_EVENTS.includes(event)) break;
  }
  return { event };
}

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("This script is for development only.");
  if (!env.resendApiKey) throw new Error("RESEND_API_KEY is not set in backend/.env.");
  if (!env.emailTestRecipient) throw new Error("EMAIL_TEST_RECIPIENT is not set in backend/.env.");

  const sentAt = new Date().toISOString();
  console.log(`From: ${env.emailFrom}\nTo:   ${env.emailTestRecipient}`);
  const result = await sendEmail({
    to: env.emailTestRecipient,
    subject: "RidePro test email",
    text: `Your RidePro test email arrived.\n\nSent: ${sentAt}\n\nDevelopment test. No action is needed.`,
    html: testHtml(sentAt),
  });
  if (result.status !== "accepted") {
    console.error(`Result: ${result.status.toUpperCase()}. No email was sent.`);
    process.exitCode = 1;
    return;
  }

  console.log(`Result: ACCEPTED by Resend (id ${result.id}). Delivery is not confirmed yet, checking...`);
  const { event, error } = await checkDelivery(result.id);
  if (event) console.log(`Last event from Resend: ${event}`);
  if (error) console.log(`Could not read the delivery status (${error}).`);
  if (event && ["bounced", "failed", "suppressed"].includes(event)) process.exitCode = 1;
  else if (event === "delivered") console.log("The recipient's mail server accepted it. It may still be in the spam folder.");
  else console.log("Delivery is NOT confirmed. Check the inbox, spam folder and https://resend.com/emails.");
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exitCode = 1;
});
