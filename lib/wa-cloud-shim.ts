// Routes the app's existing WhatsApp calls (sendWhatsApp / greenApi) to the
// Cloud API when WHATSAPP_PROVIDER=cloud, so no caller has to change.
// The logic lives in lib/wa-transport.ts (shared with the Netlify functions).
import sql from "@/lib/db";
import { cloudTextTo, waCall, waNotify, type WaResult } from "@/lib/wa-transport";
import type { TplSend } from "@/lib/wa-templates";

const db = sql as any;

/** Text to one person: free text in the window, the fallback template outside it. */
export function cloudText(phone: string | null | undefined, text: string): Promise<WaResult> {
  return cloudTextTo(db, phone, text);
}

/** greenApi(method, body) on the active provider, returning Green API's shape. */
export async function cloudAsGreen(method: string, body: any, timeoutMs = 8000): Promise<{ ok: boolean; status: number; data: any; error?: string }> {
  const r = await waCall(db, method, body, timeoutMs);
  return { ok: r.ok, status: r.status, data: r.data, error: r.error };
}

/** Notification: free text in the window, its own template (or the fallback) outside it. */
export function cloudNotify(phone: string | null | undefined, text: string, template?: TplSend): Promise<WaResult> {
  return template ? waNotify(db, phone, text, template) : cloudTextTo(db, phone, text);
}
