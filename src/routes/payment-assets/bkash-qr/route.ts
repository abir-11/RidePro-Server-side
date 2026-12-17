import { mimeForKey, readStoredFile } from "~/lib/storage";
import { getPaymentSettings } from "~/services/settings";

// Public: the bKash QR that is active right now. Never cached, so a replaced code shows at once.
export async function GET() {
  const none = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  const s = await getPaymentSettings();
  if (!s.isActive || !s.qrKey?.startsWith("payment-assets/")) return none();
  try {
    return new Response(new Uint8Array(await readStoredFile(s.qrKey)), { headers: { "Content-Type": mimeForKey(s.qrKey), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  } catch {
    return none();
  }
}
