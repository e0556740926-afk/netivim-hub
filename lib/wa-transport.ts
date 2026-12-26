// One WhatsApp transport for the app AND the Netlify functions.
// Dependency-free on purpose (relative import of ./wa-cloud only, no "@/lib/*"),
// so the self-contained functions in netlify/functions can import it too.
//
// waCall(db, method, payload) speaks Green API's method names. With
// WHATSAPP_PROVIDER=cloud it goes to the official Cloud API:
//   • inside the 24h window (the person wrote to us in the last 23h) → free text / image / buttons
//   • outside it → the fallback utility template (WA_CLOUD_FALLBACK_TEMPLATE) with the text as {{1}}
// Groups (…@g.us) and Green-only methods (getChats, setSettings…) stay on
// Green API when it's configured — the Cloud API has no groups.
// Never throws.
import {
  buttonsPayloadCloud, cloudEnabled, cloudSend, cloudState, cloudTo, imagePayload, templatePayload, textPayload, type CloudResult,
} from "./wa-cloud";

export type Db = (strings: TemplateStringsArray, ...values: any[]) => Promise<any>;
export type WaResult = { ok: boolean; status: number; id?: string; data: any; error?: string };

/** Meta error codes meaning "outside the 24h window — use a template". */
const NEEDS_TEMPLATE = new Set([131047, 131026, 470]);
const needsTemplate = (r: CloudResult) => !r.ok && NEEDS_TEMPLATE.has(Number(r.data?.error?.code));
const CLOUD_METHODS = new Set(["sendMessage", "sendInteractiveButtonsReply", "sendFileByUrl", "getStateInstance"]);

export const isGroupChat = (chatId: unknown) => /@g\.us$/.test(String(chatId || ""));
export const greenConfigured = () => !!process.env.GREENAPI_ID_INSTANCE && !!process.env.GREENAPI_API_TOKEN;
/** Is there any way to send WhatsApp at all (for "missing config" screens). */
export const waConfigured = () => cloudEnabled() || greenConfigured();
export const waProviderName = () => (cloudEnabled() ? "Cloud API" : "Green API");

export async function greenCall(method: string, body?: any, timeoutMs = 8000): Promise<WaResult> {
  if (!greenConfigured()) return { ok: false, status: 0, data: null, error: "no_config" };
  const base = (process.env.GREENAPI_API_URL || "https://api.green-api.com").replace(/\/$/, "");
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/waInstance${process.env.GREENAPI_ID_INSTANCE}/${method}/${process.env.GREENAPI_API_TOKEN}`,
      body === undefined ? { signal: ctrl.signal } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctrl.signal });
    const data: any = await res.json().catch(() => null);
    const sendLike = method.startsWith("send");
    const ok = res.ok && (!sendLike || !!data?.idMessage);
    return { ok, status: res.status, id: data?.idMessage, data, error: ok ? undefined : `${res.status} ${JSON.stringify(data)}`.slice(0, 300) };
  } catch (e: any) {
    return { ok: false, status: 0, data: null, error: e?.name === "AbortError" ? "timeout" : String(e).slice(0, 300) };
  } finally { clearTimeout(t); }
}

/** The person wrote to us in the last 23h → free-form messages are allowed. */
export async function inWindow(db: Db, to: string): Promise<boolean> {
  try {
    const rows = await db`SELECT 1 AS x FROM whatsapp_messages WHERE right(regexp_replace(phone, '\\D', '', 'g'), 9) = ${to.slice(-9)}
      AND direction = 'in' AND created_at > now() - interval '23 hours' LIMIT 1`;
    return !!rows?.[0];
  } catch { return false; }
}

const wrap = (r: CloudResult): WaResult => ({ ok: r.ok, status: r.status, id: r.id, data: r.ok ? { idMessage: r.id } : r.data, error: r.error });

async function viaFallbackTemplate(to: string, text: string): Promise<WaResult> {
  const name = process.env.WA_CLOUD_FALLBACK_TEMPLATE;
  if (!name) return { ok: false, status: 0, data: null, error: "outside_24h_no_template" };
  return wrap(await cloudSend(templatePayload(to, name, process.env.WA_CLOUD_FALLBACK_LANG || "he", [text])));
}

/** Text to one person on the Cloud API: free text in the window, the fallback template outside it. */
export async function cloudTextTo(db: Db, phone: string | null | undefined, text: string): Promise<WaResult> {
  const to = cloudTo(phone);
  if (!to) return { ok: false, status: 0, data: null, error: "bad_phone" };
  if (await inWindow(db, to)) {
    const r = await cloudSend(textPayload(to, text));
    if (!needsTemplate(r)) return wrap(r);
  }
  return viaFallbackTemplate(to, text);
}

/**
 * A named, approved template (marketing invitations etc.). quickReplies are
 * the payloads of the template's quick-reply buttons, in order — they come
 * back as the buttonId when tapped. headerImage = public URL for an image header.
 */
export async function sendTemplate(phone: string | null | undefined, name: string, opts: {
  lang?: string; params?: string[]; headerImage?: string; quickReplies?: string[]; paramName?: string;
} = {}): Promise<WaResult> {
  const to = cloudTo(phone);
  if (!to) return { ok: false, status: 0, data: null, error: "bad_phone" };
  const extra: any[] = [];
  if (opts.headerImage) extra.push({ type: "header", parameters: [{ type: "image", image: /^\d+$/.test(opts.headerImage) ? { id: opts.headerImage } : { link: opts.headerImage } }] });
  (opts.quickReplies || []).forEach((payload, i) =>
    extra.push({ type: "button", sub_type: "quick_reply", index: String(i), parameters: [{ type: "payload", payload }] }));
  const payload: any = templatePayload(to, name, opts.lang || "he", opts.params || [], extra);
  // Templates with a named variable need the name next to the value.
  if (opts.paramName) for (const c of payload.template.components || []) if (c.type === "body") c.parameters[0].parameter_name = opts.paramName;
  return wrap(await cloudSend(payload, 15000));
}

/** Green API method names, on whichever provider is active. */
export async function waCall(db: Db, method: string, body?: any, timeoutMs = 8000): Promise<WaResult> {
  if (!cloudEnabled() || isGroupChat(body?.chatId) || !CLOUD_METHODS.has(method)) {
    if (cloudEnabled() && !greenConfigured()) return { ok: false, status: 501, data: null, error: `not_supported_on_cloud:${method}` };
    return greenCall(method, body, timeoutMs);
  }
  const to = cloudTo(body?.chatId);
  switch (method) {
    case "sendMessage":
      return cloudTextTo(db, body?.chatId, String(body?.message || ""));
    case "sendInteractiveButtonsReply": {
      if (!to) return { ok: false, status: 0, data: null, error: "bad_phone" };
      // Buttons only inside the window; callers fall back to numbered text (→ template).
      if (!(await inWindow(db, to))) return { ok: false, status: 0, data: null, error: "outside_24h" };
      const buttons = (body?.buttons || []).map((b: any) => ({ id: b.buttonId, label: b.buttonText }));
      return wrap(await cloudSend(buttonsPayloadCloud(to, String(body?.body || ""), buttons, body?.footer)));
    }
    case "sendFileByUrl": {
      if (!to) return { ok: false, status: 0, data: null, error: "bad_phone" };
      if (await inWindow(db, to)) {
        const r = await cloudSend(imagePayload(to, String(body?.urlFile || ""), body?.caption), timeoutMs);
        if (!needsTemplate(r)) return wrap(r);
      }
      // Outside the window a picture needs its own template — send the text.
      return viaFallbackTemplate(to, String(body?.caption || ""));
    }
    default: { // getStateInstance
      const s = await cloudState();
      return { ok: s.ok, status: s.ok ? 200 : 0, data: { stateInstance: s.state, quality: s.quality, name: s.name } };
    }
  }
}

/** Plain text to a phone number or chat id. */
export function waText(db: Db, phoneOrChat: string, message: string, timeoutMs = 8000): Promise<WaResult> {
  const chatId = /@/.test(phoneOrChat) ? phoneOrChat : `${String(cloudTo(phoneOrChat) || phoneOrChat)}@c.us`;
  return waCall(db, "sendMessage", { chatId, message }, timeoutMs);
}

/** Connection state in Green API's words ("authorized" = OK). */
export async function waState(db: Db): Promise<string> {
  const r = await waCall(db, "getStateInstance", undefined, 8000);
  return r.ok && r.data?.stateInstance ? String(r.data.stateInstance) : r.status ? `http_${r.status}` : "unreachable";
}

/**
 * A notification to one person. Green API / inside the 24h window: the regular
 * text. Outside the window on the official number: its own approved template
 * (tpl) — and if that template isn't approved yet, the generic fallback template.
 */
export async function waNotify(db: Db, phone: string | null | undefined, text: string,
  tpl?: { name: string; params: string[]; quickReplies?: string[] }): Promise<WaResult> {
  if (!cloudEnabled() || !tpl) return waText(db, String(phone || ""), text);
  const to = cloudTo(phone);
  if (!to) return { ok: false, status: 0, data: null, error: "bad_phone" };
  if (await inWindow(db, to)) {
    const r = await cloudSend(textPayload(to, text));
    if (!needsTemplate(r)) return wrap(r);
  }
  const t = await sendTemplate(to, tpl.name, { params: tpl.params, quickReplies: tpl.quickReplies });
  if (t.ok) return t;
  return viaFallbackTemplate(to, text);
}
