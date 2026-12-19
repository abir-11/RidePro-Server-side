import { env } from "~/config/env";

export type SendResult = { ok: true; providerId: string | null } | { ok: false; error: string; permanent?: boolean };

export type OutgoingMessage = { id: string; to: string; body: string; template: string; params: string[] };

const TIMEOUT_MS = 15_000;

/** 01XXXXXXXXX → 8801XXXXXXXXX */
export const toMsisdn = (phone: string) => `88${phone}`;

async function post(url: string, init: RequestInit) {
  const res = await fetch(url, { ...init, method: "POST", signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* not JSON */
  }
  return { status: res.status, ok: res.ok, json };
}

// ───────────────────────── WhatsApp Business Cloud API ─────────────────────────

export const whatsappConfigured = () => !!(env.whatsapp.accessToken && env.whatsapp.phoneNumberId);

/** Business-initiated messages must use a template approved in WhatsApp Manager. */
export async function sendWhatsApp(m: OutgoingMessage): Promise<SendResult> {
  const { accessToken, phoneNumberId, apiVersion, templateLanguage } = env.whatsapp;
  const r = await post(`https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`, {
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: toMsisdn(m.to),
      type: "template",
      template: { name: m.template, language: { code: templateLanguage }, components: [{ type: "body", parameters: m.params.map((text) => ({ type: "text", text })) }] },
    }),
  });
  const id = (r.json?.messages as { id?: string }[] | undefined)?.[0]?.id;
  if (r.ok && id) return { ok: true, providerId: id };
  const err = r.json?.error as { message?: string; code?: number } | undefined;
  return { ok: false, error: `WhatsApp ${err?.code ?? r.status}: ${err?.message ?? "request failed"}`.slice(0, 300), permanent: r.status >= 400 && r.status < 500 && r.status !== 429 };
}

// ───────────────────────── SMS gateways (Bangladesh) ─────────────────────────

/** Add a gateway by implementing this and listing it in `gateways`. */
interface SmsGateway {
  label: string;
  configured(): boolean;
  send(m: OutgoingMessage): Promise<SendResult>;
}

/** https://ismsplus.sslwireless.com/api-documentation */
const sslWireless: SmsGateway = {
  label: "SSL Wireless",
  configured: () => !!(env.sms.apiKey && env.sms.senderId),
  async send(m) {
    const r = await post("https://smsplus.sslwireless.com/api/v3/send-sms", {
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ api_token: env.sms.apiKey, sid: env.sms.senderId, msisdn: toMsisdn(m.to), sms: m.body, csms_id: m.id.slice(-20) }),
    });
    const info = (r.json?.smsinfo as { sms_status?: string; status_message?: string; reference_id?: string }[] | undefined)?.[0];
    if (r.json?.status === "SUCCESS" && info?.sms_status === "SUCCESS") return { ok: true, providerId: info.reference_id ?? null };
    return { ok: false, error: `SSL Wireless ${String(r.json?.status_code ?? r.status)}: ${String(r.json?.error_message || info?.status_message || "request failed")}`.slice(0, 300), permanent: info?.sms_status === "INVALID" || info?.sms_status === "BLOCKED" };
  },
};

const bulkSmsBd: SmsGateway = {
  label: "BulkSMSBD",
  configured: () => !!(env.sms.apiKey && env.sms.senderId),
  async send(m) {
    const r = await post("https://bulksmsbd.net/api/smsapi", { body: new URLSearchParams({ api_key: env.sms.apiKey, senderid: env.sms.senderId, number: toMsisdn(m.to), message: m.body }) });
    const code = String(r.json?.response_code ?? r.status);
    if (code === "202") return { ok: true, providerId: r.json?.message_id ? `bulksmsbd:${String(r.json.message_id)}` : null };
    return { ok: false, error: `BulkSMSBD ${code}: ${String(r.json?.error_message || "request failed")}`.slice(0, 300), permanent: code === "1001" };
  },
};

const gateways: Record<string, SmsGateway> = { sslwireless: sslWireless, bulksmsbd: bulkSmsBd };

export const smsGateway = () => gateways[env.sms.provider];

export const smsConfigured = () => !!smsGateway()?.configured();
