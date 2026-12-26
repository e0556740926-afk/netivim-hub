// WhatsApp Cloud API (official, Meta) — the replacement for Green API.
// Off unless WHATSAPP_PROVIDER=cloud and the WA_CLOUD_* variables are set,
// so deploying this changes nothing until the switch is flipped.
//
// Env: WHATSAPP_PROVIDER=cloud, WA_CLOUD_TOKEN (system-user token),
// WA_CLOUD_PHONE_NUMBER_ID, WA_CLOUD_WABA_ID, WA_CLOUD_APP_SECRET (webhook
// signature), WA_CLOUD_VERIFY_TOKEN (webhook handshake),
// WA_CLOUD_API_VERSION (default v25.0), WA_CLOUD_FALLBACK_TEMPLATE
// (utility template with one body variable, used outside the 24h window).
import { createHmac, timingSafeEqual } from "crypto";

export const cloudEnabled = () =>
  process.env.WHATSAPP_PROVIDER === "cloud" && !!process.env.WA_CLOUD_TOKEN && !!process.env.WA_CLOUD_PHONE_NUMBER_ID;

const GRAPH = () => `https://graph.facebook.com/${process.env.WA_CLOUD_API_VERSION || "v25.0"}`;

/** Cloud API wants digits only, with the country code: 0501234567 → 972501234567. */
export function cloudTo(phone: string | null | undefined): string | null {
  let p = String(phone || "").replace(/@.*$/, "").replace(/\D/g, "");
  if (!p) return null;
  if (p.startsWith("00")) p = p.slice(2);
  if (p.startsWith("0")) p = "972" + p.slice(1);
  else if (p.length === 9) p = "972" + p;
  return p.length >= 11 && p.length <= 15 ? p : null;
}

// ── outgoing payloads (pure) ─────────────────────────────────────────
/** Reply-button titles are limited to 20 characters on the Cloud API. */
export const CLOUD_BUTTON_MAX = 20;
export function clip(s: string, n: number) { const a = [...String(s || "")]; return a.length <= n ? a.join("") : a.slice(0, n - 1).join("") + "…"; }

export function textPayload(to: string, body: string) {
  return { messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { body: String(body).slice(0, 4096), preview_url: false } };
}
export function buttonsPayloadCloud(to: string, body: string, buttons: { id: string; label: string }[], footer?: string) {
  return {
    messaging_product: "whatsapp", recipient_type: "individual", to, type: "interactive",
    interactive: {
      type: "button",
      body: { text: String(body).slice(0, 1024) },
      ...(footer ? { footer: { text: clip(footer, 60) } } : {}),
      action: { buttons: buttons.slice(0, 3).map(b => ({ type: "reply", reply: { id: String(b.id).slice(0, 256), title: clip(b.label, CLOUD_BUTTON_MAX) } })) },
    },
  };
}
/** A list message (up to 10 rows; inside the 24h window). Row ids come back as list_reply ids. */
export function listPayloadCloud(to: string, body: string, button: string, rows: { id: string; title: string; description?: string }[]) {
  return {
    messaging_product: "whatsapp", recipient_type: "individual", to, type: "interactive",
    interactive: {
      type: "list",
      body: { text: String(body).slice(0, 1024) },
      action: {
        button: clip(button, 20),
        sections: [{ rows: rows.slice(0, 10).map(r => ({ id: String(r.id).slice(0, 200), title: clip(r.title, 24), ...(r.description ? { description: clip(r.description, 72) } : {}) })) }],
      },
    },
  };
}
/** A message with one link button (allowed inside the 24h window). */
export function ctaUrlPayload(to: string, body: string, label: string, url: string, footer?: string) {
  return {
    messaging_product: "whatsapp", recipient_type: "individual", to, type: "interactive",
    interactive: {
      type: "cta_url",
      body: { text: String(body).slice(0, 1024) },
      ...(footer ? { footer: { text: clip(footer, 60) } } : {}),
      action: { name: "cta_url", parameters: { display_text: clip(label, 20), url } },
    },
  };
}
export function imagePayload(to: string, link: string, caption?: string) {
  return { messaging_product: "whatsapp", recipient_type: "individual", to, type: "image", image: { link, ...(caption ? { caption: String(caption).slice(0, 1024) } : {}) } };
}
/** Template variables may not contain newlines, tabs or 4+ spaces in a row. */
export function templateParam(s: string) {
  return String(s || "").replace(/[\r\n\t]+/g, " · ").replace(/ {4,}/g, "   ").trim().slice(0, 1000) || "—";
}
export function templatePayload(to: string, name: string, lang: string, bodyParams: string[] = [], extra: any[] = []) {
  const components: any[] = [...extra];
  if (bodyParams.length) components.push({ type: "body", parameters: bodyParams.map(t => ({ type: "text", text: templateParam(t) })) });
  return { messaging_product: "whatsapp", recipient_type: "individual", to, type: "template", template: { name, language: { code: lang }, ...(components.length ? { components } : {}) } };
}

// ── HTTP ─────────────────────────────────────────────────────────────
export type CloudResult = { ok: boolean; status: number; id?: string; data: any; error?: string };
export async function cloudCall(path: string, body?: any, timeoutMs = 10000): Promise<CloudResult> {
  const token = process.env.WA_CLOUD_TOKEN;
  if (!token) return { ok: false, status: 0, data: null, error: "no_config" };
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${GRAPH()}/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: ctrl.signal,
    });
    const data: any = await res.json().catch(() => null);
    const id = data?.messages?.[0]?.id;
    return res.ok ? { ok: true, status: res.status, id, data } : { ok: false, status: res.status, data, error: String(data?.error?.message || res.status).slice(0, 300) };
  } catch (e: any) {
    return { ok: false, status: 0, data: null, error: e?.name === "AbortError" ? "timeout" : String(e).slice(0, 300) };
  } finally { clearTimeout(t); }
}
/**
 * The picture an approved template was submitted with (made by hand in WhatsApp Manager, so it isn't on our
 * site), and the name of its body variable when the template uses named parameters. Never throws.
 */
export async function templateHeader(name: string): Promise<{ image?: string; paramName?: string; error?: string }> {
  const r = await cloudCall(`${wabaId()}/message_templates?name=${encodeURIComponent(name)}&fields=name,status,components,parameter_format`);
  const t = (r.data?.data || []).find((x: any) => x.name === name);
  if (!r.ok || !t) return { error: r.error || "template not found" };
  const part = (type: string) => (t.components || []).find((c: any) => c.type === type);
  return {
    image: part("HEADER")?.example?.header_handle?.[0],
    paramName: String(t.parameter_format || "").toUpperCase() === "NAMED" ? part("BODY")?.example?.body_text_named_params?.[0]?.param_name : undefined,
  };
}

/** Copies a picture into WhatsApp's media store and returns its id, for pictures Meta can't fetch by link. Never throws. */
export async function uploadMediaFromUrl(url: string, timeoutMs = 10000): Promise<{ id?: string; error?: string }> {
  try {
    const img = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!img.ok) return { error: `download ${img.status}` };
    const bytes = await img.arrayBuffer();
    const head = new Uint8Array(bytes.slice(0, 4));
    const type = head[0] === 0xff && head[1] === 0xd8 ? "image/jpeg" : head[0] === 0x89 && head[1] === 0x50 ? "image/png" : "";
    const about = `${img.headers.get("content-type") || "?"} ${bytes.byteLength}B`;
    if (!type) return { error: `not jpeg/png (${about})` };
    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("type", type);
    form.append("file", new Blob([bytes], { type }), type === "image/png" ? "header.png" : "header.jpg");
    const res = await fetch(`${GRAPH()}/${process.env.WA_CLOUD_PHONE_NUMBER_ID}/media`, {
      method: "POST", headers: { Authorization: `Bearer ${process.env.WA_CLOUD_TOKEN}` }, body: form, signal: AbortSignal.timeout(timeoutMs),
    });
    const data: any = await res.json().catch(() => null);
    return data?.id ? { id: String(data.id) } : { error: `media upload (${about}): ${data?.error?.message || res.status}`.slice(0, 300) };
  } catch (e) { return { error: String(e).slice(0, 300) }; }
}

/** Uploads a sample image for a template header (Meta's resumable upload) and returns its handle. Never throws. */
export async function uploadTemplateImage(imageUrl: string, timeoutMs = 15000): Promise<{ handle?: string; error?: string }> {
  const token = process.env.WA_CLOUD_TOKEN;
  const app = process.env.WA_CLOUD_APP_ID || "1140503758900850"; // public app id of "Netivim Bot"
  if (!token) return { error: "no_config" };
  try {
    const img = await fetch(imageUrl, { signal: AbortSignal.timeout(timeoutMs) });
    if (!img.ok) return { error: `image ${img.status}` };
    const bytes = await img.arrayBuffer();
    const start = await cloudCall(`${app}/uploads?file_length=${bytes.byteLength}&file_type=image/jpeg`, {}, timeoutMs);
    if (!start.ok || !start.data?.id) return { error: `upload session: ${start.error || "no id"}` };
    const res = await fetch(`${GRAPH()}/${start.data.id}`, {
      method: "POST", headers: { Authorization: `OAuth ${token}`, file_offset: "0" }, body: bytes, signal: AbortSignal.timeout(timeoutMs),
    });
    const data: any = await res.json().catch(() => null);
    return data?.h ? { handle: String(data.h) } : { error: `upload: ${data?.error?.message || res.status}`.slice(0, 300) };
  } catch (e) { return { error: String(e).slice(0, 300) }; }
}
export const cloudSend = (payload: any, timeoutMs?: number) => cloudCall(`${process.env.WA_CLOUD_PHONE_NUMBER_ID}/messages`, payload, timeoutMs);

/** Number health, in Green API's words so the settings screen keeps working. */
export async function cloudState(): Promise<{ ok: boolean; state: string; quality?: string; name?: string }> {
  const r = await cloudCall(`${process.env.WA_CLOUD_PHONE_NUMBER_ID}?fields=status,quality_rating,verified_name,code_verification_status`, undefined, 6000);
  if (!r.ok) return { ok: false, state: "unknown" };
  const s = String(r.data?.status || "").toUpperCase();
  return { ok: true, state: s === "CONNECTED" || s === "" ? "authorized" : s.toLowerCase(), quality: r.data?.quality_rating, name: r.data?.verified_name };
}

/**
 * The WhatsApp account that owns the number (Business settings → WhatsApp accounts).
 * WA_CLOUD_ACCOUNT_ID wins: WA_CLOUD_WABA_ID first held the "messaging account" id
 * from Meta's new account structure, which subscribed_apps rejects.
 */
export const wabaId = () => process.env.WA_CLOUD_ACCOUNT_ID || process.env.WA_CLOUD_WABA_ID || "";

/**
 * Meta only delivers incoming messages when the WhatsApp Business Account is
 * subscribed to our app (POST /{waba}/subscribed_apps). Idempotent — checks first.
 */
export async function ensureWabaSubscribed(): Promise<{ ok: boolean; changed: boolean; error?: string }> {
  const waba = wabaId();
  if (!waba) return { ok: false, changed: false, error: "no WA_CLOUD_ACCOUNT_ID" };
  const cur = await cloudCall(`${waba}/subscribed_apps`, undefined, 8000);
  if (cur.ok && Array.isArray(cur.data?.data) && cur.data.data.length > 0) return { ok: true, changed: false };
  const r = await cloudCall(`${waba}/subscribed_apps`, {}, 8000);
  return { ok: r.ok, changed: r.ok, error: r.ok ? undefined : r.error };
}

// ── incoming webhook ─────────────────────────────────────────────────
/** X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(raw body, app secret). */
export function verifySignature(raw: string, header: string | null, secret: string | undefined): boolean {
  secret = String(secret || "").trim(); // a pasted secret often carries a trailing space / newline
  if (!secret || !header?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", secret).update(raw, "utf8").digest("hex");
  const a = Buffer.from(header.slice(7)), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type CloudIncoming = {
  from: string; id: string; name: string | null; phoneNumberId: string | null;
  input: { text: string; buttonId: string | null; stanzaId: string | null; kind: "text" | "button" } | null;
  type: string; raw: any;
};
/** Flattens a webhook body into the messages it carries (statuses are skipped). */
export function parseCloudWebhook(body: any): CloudIncoming[] {
  const out: CloudIncoming[] = [];
  for (const entry of body?.entry || []) for (const ch of entry?.changes || []) {
    const v = ch?.value; if (!v?.messages) continue;
    const names = new Map<string, string>((v.contacts || []).map((c: any) => [String(c.wa_id), c?.profile?.name || ""]));
    for (const m of v.messages) {
      const ctx = m?.context?.id || null;
      let input: CloudIncoming["input"] = null;
      if (m.type === "text" && m.text?.body) input = { text: String(m.text.body), buttonId: null, stanzaId: ctx, kind: "text" };
      else if (m.type === "interactive") {
        const r = m.interactive?.button_reply || m.interactive?.list_reply;
        if (r) input = { text: String(r.title || ""), buttonId: r.id != null ? String(r.id) : null, stanzaId: ctx, kind: "button" };
      } else if (m.type === "button" && m.button) {
        // Quick-reply button on a template: the payload is what we set when sending.
        input = { text: String(m.button.text || ""), buttonId: m.button.payload ? String(m.button.payload) : null, stanzaId: ctx, kind: "button" };
      }
      out.push({ from: String(m.from), id: String(m.id), name: names.get(String(m.from)) || null, phoneNumberId: v?.metadata?.phone_number_id || null, input, type: String(m.type), raw: m });
    }
  }
  return out;
}

export type CloudStatus = { id: string; status: "sent" | "delivered" | "read" | "failed" | string; at: Date | null; error: string | null };
/** Flattens a webhook body into the delivery receipts it carries (sent / delivered / read / failed). */
export function parseCloudStatuses(body: any): CloudStatus[] {
  const out: CloudStatus[] = [];
  for (const entry of body?.entry || []) for (const ch of entry?.changes || []) {
    for (const st of ch?.value?.statuses || []) {
      if (!st?.id || !st?.status) continue;
      const ts = Number(st.timestamp);
      const e = Array.isArray(st.errors) && st.errors[0] ? `${st.errors[0].code || ""} ${st.errors[0].title || st.errors[0].message || ""}`.trim() : null;
      out.push({ id: String(st.id), status: String(st.status), at: Number.isFinite(ts) && ts > 0 ? new Date(ts * 1000) : null, error: e });
    }
  }
  return out;
}
