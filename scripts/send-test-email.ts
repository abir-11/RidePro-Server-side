// Checks the Gmail login in .env, and can send sample emails.
//   npm run email:test                          only logs in to Gmail, sends nothing
//   npm run email:test -- you@example.com       sends a sample verification code and Train Pass to that address
import { env } from "../src/config/env";
import { closeMailer, mailer } from "../src/config/mailer";
import { sendEmail } from "../src/modules/email/email.service";
import { brandedHtml, brandedText, otpEmail, type MailContent } from "../src/modules/email/email.templates";

const sample: MailContent = {
  title: "Your Train Pass is approved",
  lines: ["Hi Sample Student,", "This is a test of the Train Pass email. It is not a real booking."],
  pass: { id: "TP-SAMPLE01", bookingCode: "RP-SAMPLE01", passenger: "Sample Student", route: "Mirpur, Dhaka", course: "Beginner motorcycle course", date: "Sat, 20 Dec 2026", time: "10:00 AM to 11:30 AM", trainer: "Sample Trainer", trainerPhone: null, vehicle: "Training motorcycle" },
};

async function main() {
  if (!env.emailConfigured) throw new Error("Set EMAIL_USER and EMAIL_PASS in backend/.env first.");
  await mailer().verify();
  console.log("Gmail accepted EMAIL_USER and EMAIL_PASS.");
  const to = process.argv[2];
  if (!to) return;
  for (const mail of [otpEmail({ name: "Sample Student", code: "123456", minutes: 5, purpose: "SIGNUP" }), { subject: `${sample.title} (RP-SAMPLE01)`, html: brandedHtml(sample), text: brandedText(sample) }]) {
    const r = await sendEmail({ to, ...mail, subject: `[Test] ${mail.subject}` });
    console.log(`${mail.subject}: ${r.status}${r.status === "skipped" ? ` (${r.reason})` : ""}`);
    if (r.status !== "accepted") process.exitCode = 1;
  }
}

main()
  .catch((e: Error & { code?: string }) => {
    console.error(e.code === "EAUTH" ? "Gmail refused the login. Create a new App Password and put it in EMAIL_PASS." : `Failed: ${e.message}`);
    process.exitCode = 1;
  })
  .finally(() => {
    closeMailer();
    process.exit();
  });
