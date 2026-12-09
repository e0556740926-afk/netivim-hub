// Routes the app's existing WhatsApp calls (sendWhatsApp / greenApi) to the
// Cloud API when WHATSAPP_PROVIDER=cloud, so no caller has to change.
// Inside the 24h customer-service window a plain message goes out; outside
// it (or when Meta answers "re-engagement required") the text goes inside
// the fallback utility template. Never throws.
import sql from "@/lib/db";
import {
  buttonsPayloadCloud, cloudSend, cloudState, cloudTo, imagePayload, templatePayload, textPayload, type CloudResult,
} from "@/lib/wa-cloud";

/** Meta error codes meaning "outside the 24h window — use a template". */
const NEEDS_TEMPLATE = new Set([131047, 131026, 470]);
const needsTemplate = (r: CloudResult) => !r.ok && NEEDS_TEMPLATE.has(Number(r.data?.error?.code));

async function inWindow(to: string): Promise<boolean> {
  try {
    const [r] = await sql`SELECT 1 AS x FROM whatsapp_messages WHERE phone = ${to} AND direction = 'in' AND created_at > now() - interval '23 hours' LIMIT 1`;
    return !!r;
  } catch { return false; }
}

async function viaTemplate(to: string, text: string): Promise<CloudResult> {
  const name = process.env.WA_CLOUD_FALLBACK_TEMPLATE;
  if (!name) return { ok: false, status: 0, data: null, error: "outside_24h_no_template" };
  return cloudSend(templatePayload(to, name, process.env.WA_CLOUD_FALLBACK_LANG || "he", [text]));
}

/** Text to one person: free text in the window, the fallback template outside it. */
export async function cloudText(phone: string | null | undefined, text: string): Promise<CloudResult> {
  const to = cloudTo(phone);
  if (!to) return { ok: false, status: 0, data: null, error: "bad_phone" };
  if (await inWindow(to)) {
    const r = await cloudSend(textPayload(to, text));
    if (!needsTemplate(r)) return r;
  }
  return viaTemplate(to, text);
}

/** greenApi(method, body) on the Cloud API, returning Green API's shape. */
export async function cloudAsGreen(method: string, body: any): Promise<{ ok: boolean; status: number; data: any; error?: string }> {
  const wrap = (r: CloudResult) => ({ ok: r.ok, status: r.status, data: r.ok ? { idMessage: r.id } : r.data, error: r.error });
  const to = cloudTo(body?.chatId);
  switch (method) {
    case "sendMessage":
      return wrap(await cloudText(body?.chatId, String(body?.message || "")));
    case "sendInteractiveButtonsReply": {
      if (!to) return { ok: false, status: 0, data: null, error: "bad_phone" };
      // Buttons only inside the window; the caller falls back to numbered text (→ template).
      if (!(await inWindow(to))) return { ok: false, status: 0, data: null, error: "outside_24h" };
      const buttons = (body?.buttons || []).map((b: any) => ({ id: b.buttonId, label: b.buttonText }));
      return wrap(await cloudSend(buttonsPayloadCloud(to, String(body?.body || ""), buttons, body?.footer)));
    }
    case "sendFileByUrl": {
      if (!to) return { ok: false, status: 0, data: null, error: "bad_phone" };
      if (await inWindow(to)) {
        const r = await cloudSend(imagePayload(to, String(body?.urlFile || ""), body?.caption));
        if (!needsTemplate(r)) return wrap(r);
      }
      // Outside the window the picture can't go without its own template — send the text.
      return wrap(await viaTemplate(to, String(body?.caption || "")));
    }
    case "getStateInstance": {
      const s = await cloudState();
      return { ok: s.ok, status: s.ok ? 200 : 0, data: { stateInstance: s.state, quality: s.quality, name: s.name } };
    }
    default:
      return { ok: false, status: 501, data: null, error: `not_supported_on_cloud:${method}` };
  }
}
