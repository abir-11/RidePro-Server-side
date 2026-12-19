import { env } from "~/config/env";

export function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Everything printed on a Train Pass. */
export type TrainPass = {
  id: string;
  bookingCode: string;
  passenger: string;
  route: string;
  course: string;
  date: string;
  time: string;
  trainer: string;
  trainerPhone: string | null;
  vehicle: string;
};

export type MailContent = {
  title: string;
  lines: string[];
  /** Label and value pairs, for example the details of a booking. */
  facts?: [string, string][];
  code?: string;
  pass?: TrainPass;
  cta?: { label: string; url: string };
  footnote?: string;
  support?: string;
  /** The line mail apps show next to the subject. The first line is used without it. */
  preview?: string;
};

/** The pass has the number of its booking, so staff can look it up: RP-7K2M9QXA becomes TP-7K2M9QXA. */
export const trainPassId = (bookingCode: string) => `TP-${bookingCode.replace(/^RP-/, "")}`;

const FONT = "font-family:Inter,'Segoe UI',Helvetica,Arial,sans-serif";
const C = { forest: "#123f2c", copper: "#b4530f", amber: "#f0a04b", ink: "#15271d", muted: "#5d6c63", sage: "#f4f7f2", line: "#cfe0d3", page: "#eef2ec" };

// ───────────────────────── Parts ─────────────────────────

const codeBox = (code: string) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:24px 0"><tr><td align="center" style="${FONT};padding:22px 8px;background:${C.sage};border:1px solid ${C.line};border-radius:14px;font-size:36px;line-height:1.2;font-weight:700;letter-spacing:10px;color:${C.forest}" class="code">${escapeHtml(code)}</td></tr></table>`;

const factsTable = (facts: [string, string][]) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;background:${C.sage};border-radius:14px">${facts.map(([k, v]) => `<tr><td style="${FONT};padding:10px 18px;font-size:13px;color:${C.muted};width:38%;vertical-align:top">${escapeHtml(k)}</td><td style="${FONT};padding:10px 18px 10px 0;font-size:14px;font-weight:600;color:${C.forest}">${escapeHtml(v)}</td></tr>`).join("")}</table>`;

const button = (cta: { label: string; url: string }) =>
  `<p style="margin:26px 0 8px"><a href="${escapeHtml(encodeURI(cta.url))}" style="${FONT};background:${C.copper};color:#ffffff;padding:14px 26px;border-radius:999px;text-decoration:none;font-weight:600;font-size:15px;display:inline-block">${escapeHtml(cta.label)}</a></p>`;

const field = (label: string, value: string, size = 15) =>
  `<p style="${FONT};margin:0 0 3px;font-size:11px;line-height:1.4;color:${C.muted}">${escapeHtml(label)}</p><p style="${FONT};margin:0;font-size:${size}px;line-height:1.35;font-weight:700;color:${C.forest}">${escapeHtml(value)}</p>`;

/** Two fields next to each other. They stack on a narrow phone. */
const pair = (a: string, b: string) =>
  `<tr><td style="padding:0 24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td class="col" width="50%" style="padding:0 12px 18px 0;vertical-align:top">${a}</td><td class="col" width="50%" style="padding:0 0 18px;vertical-align:top">${b}</td></tr></table></td></tr>`;

/** The ticket: a header with the status, the details, a tear line, and a stub with the pass number. */
const passCard = (p: TrainPass) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:22px 0;border:1px solid ${C.line};border-radius:18px;overflow:hidden;background:#ffffff">
<tr><td style="background:${C.forest};padding:18px 24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td style="${FONT};font-size:18px;font-weight:700;color:#ffffff">Train Pass</td>
<td align="right"><span style="${FONT};display:inline-block;background:#dff3e5;color:#14532d;border-radius:999px;padding:6px 14px;font-size:13px;font-weight:700">Approved</span></td>
</tr></table></td></tr>
<tr><td style="padding:22px 24px 18px">${field("Passenger name", p.passenger, 22)}</td></tr>
<tr><td style="padding:0 24px 18px">${field("Route", p.route, 17)}</td></tr>
${pair(field("Date", p.date), field("Time (Bangladesh)", p.time))}
${pair(field("Course", p.course), field("Vehicle", p.vehicle))}
${pair(field("Trainer", p.trainer), p.trainerPhone ? field("Trainer phone", p.trainerPhone) : field("Status", "Approved"))}
<tr><td style="border-top:2px dashed ${C.line};background:${C.sage};padding:18px 24px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td class="col stub" style="vertical-align:top;padding-bottom:4px">${field("Pass ID", p.id, 20)}</td>
<td class="col" style="vertical-align:top;padding-bottom:4px">${field("Booking ID", p.bookingCode)}</td>
</tr></table></td></tr></table>`;

// ───────────────────────── The layout ─────────────────────────

/** The one branded layout for every RidePro email. Inline styles and tables, because email clients need them. */
export function brandedHtml(c: MailContent) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${escapeHtml(c.title)}</title>
<style>@media (max-width:480px){.body{padding:24px 18px!important}.edge{padding-left:18px!important;padding-right:18px!important}.stub{padding-bottom:14px!important}.col{display:block!important;width:100%!important;padding-right:0!important}.code{font-size:30px!important;letter-spacing:7px!important}}</style></head>
<body style="margin:0;padding:0;background:${C.page}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(c.preview ?? c.lines.at(1) ?? c.lines[0] ?? "")}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.page}"><tr><td align="center" style="padding:28px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:20px;overflow:hidden">
<tr><td class="edge" style="${FONT};background:${C.forest};padding:22px 30px;font-size:22px;font-weight:700;color:#ffffff">Ride<span style="color:${C.amber}">Pro</span></td></tr>
<tr><td class="body" style="${FONT};padding:30px;color:${C.ink}">
<h1 style="${FONT};margin:0 0 14px;font-size:22px;line-height:1.3;color:${C.forest}">${escapeHtml(c.title)}</h1>
${c.lines.map((l) => `<p style="${FONT};margin:0 0 12px;font-size:15px;line-height:1.65">${escapeHtml(l)}</p>`).join("")}${c.code ? codeBox(c.code) : ""}${c.pass ? passCard(c.pass) : ""}${c.facts?.length ? factsTable(c.facts) : ""}${c.cta ? button(c.cta) : ""}
${c.footnote ? `<p style="${FONT};margin:18px 0 0;font-size:13px;line-height:1.6;color:${C.muted}">${escapeHtml(c.footnote)}</p>` : ""}
</td></tr>
<tr><td class="edge" style="${FONT};padding:18px 30px;background:${C.sage};font-size:12px;line-height:1.7;color:${C.muted}">${escapeHtml(c.support || `Need help? Write to us at ${env.appUrl}/contact`)}<br>RidePro, Dhaka, Bangladesh</td></tr>
</table></td></tr></table></body></html>`;
}

const passRows = (p: TrainPass): [string, string][] => [
  ["Pass ID", p.id],
  ["Status", "Approved"],
  ["Passenger name", p.passenger],
  ["Route", p.route],
  ["Date", p.date],
  ["Time (Bangladesh)", p.time],
  ["Course", p.course],
  ["Vehicle", p.vehicle],
  ["Trainer", p.trainer],
  ...(p.trainerPhone ? ([["Trainer phone", p.trainerPhone]] as [string, string][]) : []),
  ["Booking ID", p.bookingCode],
];

/** The same content for mail apps that show no HTML. */
export function brandedText(c: MailContent) {
  const rows = [...(c.pass ? passRows(c.pass) : []), ...(c.facts ?? [])];
  return [c.title, "", ...c.lines, ...(c.code ? ["", c.code] : []), ...(rows.length ? ["", ...rows.map(([k, v]) => `${k}: ${v}`)] : []), ...(c.cta ? ["", `${c.cta.label}: ${c.cta.url}`] : []), ...(c.footnote ? ["", c.footnote] : []), "", c.support || `Need help? ${env.appUrl}/contact`, "RidePro, Dhaka, Bangladesh"].join("\n");
}

export const simpleHtml = (title: string, lines: string[], cta?: { label: string; url: string }) => brandedHtml({ title, lines, cta });

// ───────────────────────── Messages ─────────────────────────

const OTP_INTRO = {
  SIGNUP: "Welcome to RidePro. Enter this code to confirm your email address and activate your account.",
  LOGIN: "Enter this code to confirm your email address and finish logging in.",
  GOOGLE: "Enter this code to finish signing in to RidePro.",
};

/** The 6-digit code of a signup or sign-in. */
export function otpEmail({ name, code, minutes, purpose }: { name: string; code: string; minutes: number; purpose: keyof typeof OTP_INTRO }) {
  const content: MailContent = {
    title: purpose === "SIGNUP" ? "Confirm your email address" : "Your verification code",
    lines: [`Hi ${name},`, OTP_INTRO[purpose]],
    code,
    footnote: `The code works once and expires in ${minutes} minutes. Never share it: RidePro staff will not ask for it. If you did not request this code, you can ignore this email.`,
  };
  return { subject: "Your RidePro verification code", html: brandedHtml(content), text: brandedText(content) };
}
