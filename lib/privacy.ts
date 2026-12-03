// Privacy & consent (server side): organisation details, versioned consent
// records, opt-out ("הסר") across channels, and the per-person export / erase
// used for access and deletion requests. Everything that sends a message to
// an event registrant asks isSuppressed() first.
import { createHash } from "crypto"
import sql from "@/lib/db"
import { normalizePhone, normalizeEmail } from "@/lib/messaging/normalize"
import { CONSENT_TEXTS, type ConsentKind, type PrivacyPublic } from "@/lib/privacy-texts"

// ── organisation details (app_settings) ─────────────────────────────
export type PrivacyConfig = PrivacyPublic & {
  org_address: string
  privacy_contact: string
  policy_date: string
  retention_enabled: boolean
}
const KEYS: Record<keyof PrivacyConfig, string> = {
  org_name: "privacy_org_name",
  org_reg: "privacy_org_reg",
  org_address: "privacy_org_address",
  privacy_email: "privacy_email",
  privacy_contact: "privacy_contact",
  policy_version: "privacy_policy_version",
  policy_date: "privacy_policy_date",
  retention_enabled: "privacy_retention_enabled",
}
const DEFAULTS: PrivacyConfig = {
  org_name: "", org_reg: "", org_address: "", privacy_email: "", privacy_contact: "",
  policy_version: "1.0", policy_date: "12.2026", retention_enabled: false,
}
let cache: { v: PrivacyConfig; at: number } | null = null

export async function getPrivacyConfig(): Promise<PrivacyConfig> {
  if (cache && Date.now() - cache.at < 60_000) return cache.v
  try {
    const rows = await sql`SELECT key, value FROM app_settings WHERE key = ANY(${Object.values(KEYS)})`
    const m = new Map((rows as any[]).map(r => [r.key, String(r.value ?? "")]))
    const v = { ...DEFAULTS }
    for (const [k, key] of Object.entries(KEYS) as [keyof PrivacyConfig, string][]) {
      if (!m.has(key)) continue
      ;(v as any)[k] = k === "retention_enabled" ? m.get(key) === "true" : m.get(key)
    }
    cache = { v, at: Date.now() }
    return v
  } catch { return DEFAULTS }
}

export async function setPrivacyConfig(patch: Partial<PrivacyConfig>) {
  for (const [k, key] of Object.entries(KEYS) as [keyof PrivacyConfig, string][]) {
    if (!(k in patch)) continue
    const raw = (patch as any)[k]
    const value = k === "retention_enabled" ? String(raw === true || raw === "true") : String(raw ?? "").trim().slice(0, 300)
    await sql`INSERT INTO app_settings (key, value) VALUES (${key}, ${value}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
  }
  cache = null
}

export function publicPrivacy(c: PrivacyConfig): PrivacyPublic {
  return { org_name: c.org_name, org_reg: c.org_reg, privacy_email: c.privacy_email, policy_version: c.policy_version }
}

// ── consent texts ───────────────────────────────────────────────────
const textIds = new Map<string, number>()
/** Id of the stored copy of the wording shown on screen (created on first use). */
export async function consentTextId(kind: ConsentKind): Promise<number | null> {
  const t = CONSENT_TEXTS[kind], k = `${kind}:${t.version}`
  if (textIds.has(k)) return textIds.get(k)!
  try {
    const [row] = await sql`INSERT INTO consent_texts (kind, version, text) VALUES (${kind}, ${t.version}, ${t.text})
      ON CONFLICT (kind, version) DO UPDATE SET kind = EXCLUDED.kind RETURNING id`
    const id = Number(row.id); textIds.set(k, id); return id
  } catch { return null }
}

// ── addresses ───────────────────────────────────────────────────────
/** "+9725…" — the form msg_endpoints / msg_suppressions use for phones. */
export function phoneNorm(raw: unknown): string | null {
  const p = normalizePhone(raw)
  return p?.valid ? p.norm : null
}
/** Last 9 digits — matches a phone however it was typed in any table. */
export function phoneTail(raw: unknown): string {
  return String(raw ?? "").replace(/\D/g, "").slice(-9)
}
/** One-way marker kept after erasure so we never message that address again. */
export function hashValue(v: string) {
  return "sha256:" + createHash("sha256").update(v).digest("hex")
}

/** True when this phone opted out ("הסר") or was erased. Never throws (fails closed only on a real match). */
export async function isSuppressed(phone: unknown, channel: "whatsapp" | "sms" = "whatsapp"): Promise<boolean> {
  const norm = phoneNorm(phone)
  if (!norm) return false
  try {
    const [hit] = await sql`SELECT 1 AS x FROM msg_suppressions WHERE value_norm = ANY(${[norm, hashValue(norm)]}::text[]) AND channel IN (${channel}, 'all') LIMIT 1`
    return !!hit
  } catch { return false }
}

async function recipientFor(name: string, phone: string | null, email: string | null, source: string, tag: string): Promise<number | null> {
  const eps = [phone && { kind: "phone", norm: phone }, email && { kind: "email", norm: email }].filter(Boolean) as { kind: string; norm: string }[]
  if (!eps.length) return null
  let rid: number | null = null
  for (const e of eps) {
    const [hit] = await sql`SELECT recipient_id FROM msg_endpoints WHERE kind = ${e.kind} AND value_norm = ${e.norm} LIMIT 1`
    if (hit) { rid = Number(hit.recipient_id); break }
  }
  if (!rid) { const [r] = await sql`INSERT INTO msg_recipients (full_name, created_by) VALUES (${name.slice(0, 200)}, ${tag}) RETURNING id`; rid = Number(r.id) }
  for (const e of eps) await sql`INSERT INTO msg_endpoints (recipient_id, kind, value_raw, value_norm, is_valid, source) VALUES (${rid}, ${e.kind}, ${e.norm}, ${e.norm}, true, ${source}) ON CONFLICT (kind, value_norm) DO NOTHING`
  return rid
}

/**
 * Records the marketing checkbox from a public form: one row per channel
 * the person gave an address for, tied to the exact wording, the form and
 * the policy version. Only called when the box was ticked — leaving it
 * empty writes nothing (no consent ≠ a refusal to record). Never throws.
 */
export async function recordMarketingConsent(p: { name: string; phone?: string | null; email?: string | null; formRef: string; source: string }): Promise<number | null> {
  try {
    const cfg = await getPrivacyConfig()
    const ph = phoneNorm(p.phone), em = normalizeEmail(p.email)?.valid ? normalizeEmail(p.email)!.norm : null
    const rid = await recipientFor(p.name, ph, em, p.source, "טופס")
    if (!rid) return null
    const textId = await consentTextId("marketing")
    const channels = [...(ph ? ["whatsapp", "sms"] : []), ...(em ? ["email"] : [])]
    let first: number | null = null
    for (const ch of channels) {
      const [row] = await sql`INSERT INTO msg_consents (recipient_id, channel, topic, status, source, evidence, created_by, consent_text_id, form_ref, policy_version)
        VALUES (${rid}, ${ch}, 'marketing', 'granted', ${p.source}, ${p.formRef}, 'נרשם', ${textId}, ${p.formRef}, ${cfg.policy_version}) RETURNING id`
      first ??= Number(row.id)
    }
    return first
  } catch (e) { console.error("[privacy] consent", e instanceof Error ? e.message : e); return null }
}

/**
 * "הסר" / "stop" from a phone: blocks every further message to it (all
 * channels, campaigns and event messages) and revokes recorded marketing
 * consent. Idempotent. Returns true when it was already blocked.
 */
export async function stopPhone(rawPhone: string, source: string): Promise<boolean> {
  const norm = phoneNorm(rawPhone)
  if (!norm) return false
  const [ins] = await sql`INSERT INTO msg_suppressions (channel, value_norm, reason, source) VALUES ('all', ${norm}, 'stop', ${source}) ON CONFLICT DO NOTHING RETURNING id`
  const rids = await sql`SELECT recipient_id FROM msg_endpoints WHERE kind = 'phone' AND value_norm = ${norm}`
  for (const r of rids as any[]) for (const ch of ["whatsapp", "sms", "email"]) {
    await sql`INSERT INTO msg_consents (recipient_id, channel, topic, status, source, evidence, created_by) VALUES (${r.recipient_id}, ${ch}, 'marketing', 'revoked', 'הנמען השיב "הסר"', ${source}, 'נמען')`
  }
  return !ins
}

/** Manual "remove from every mailing" for a phone and/or email (person card / privacy page). */
export async function stopEverywhere(p: { phone?: string; email?: string }, actor: string) {
  const out: string[] = []
  if (p.phone && phoneNorm(p.phone)) { await stopPhone(p.phone, `ידני: ${actor}`); out.push(phoneNorm(p.phone)!) }
  const em = normalizeEmail(p.email)
  if (em?.valid) {
    await sql`INSERT INTO msg_suppressions (channel, value_norm, reason, source) VALUES ('all', ${em.norm}, 'manual', ${`ידני: ${actor}`}) ON CONFLICT DO NOTHING`
    const rids = await sql`SELECT recipient_id FROM msg_endpoints WHERE kind = 'email' AND value_norm = ${em.norm}`
    for (const r of rids as any[]) await sql`INSERT INTO msg_consents (recipient_id, channel, topic, status, source, evidence, created_by) VALUES (${r.recipient_id}, 'email', 'marketing', 'revoked', 'הסרה ידנית', ${actor}, ${actor})`
    out.push(em.norm)
  }
  return out
}

// ── access & erasure requests ───────────────────────────────────────
type Who = { phone?: string; email?: string }
function who(p: Who) {
  const tail = phoneTail(p.phone)
  const em = normalizeEmail(p.email)
  return { tail: tail.length === 9 ? tail : "", email: em?.valid ? em.norm : "", phone: phoneNorm(p.phone) || "" }
}

/** Everything the system holds about one person, by phone and/or email. */
export async function exportPerson(p: Who) {
  const w = who(p)
  if (!w.tail && !w.email) throw new Error("יש להזין טלפון נייד או כתובת מייל תקינים")
  const byPhone = (col: string) => `right(regexp_replace(COALESCE(${col},''),'\\D','','g'),9) = $1 AND $1 <> ''`
  const byEmail = (col: string) => `lower(btrim(COALESCE(${col},''))) = $2 AND $2 <> ''`
  const q = (s: string) => sql.query(s, [w.tail, w.email]).catch(() => [])
  const [attendees, leads, contacts, invitees, recipients, newsletter, callbacks, messages] = await Promise.all([
    q(`SELECT a.id, a.event_id, e.name AS event, a.name, a.phone, a.email, a.registration_answers, a.waitlisted, a.checked_in, a.declined_at, a.marketing_opt_in, a.age_band, a.companion_of, a.created_at
       FROM event_attendees a JOIN events e ON e.id = a.event_id WHERE ${byPhone("a.phone")} OR ${byEmail("a.email")} ORDER BY a.id`),
    q(`SELECT id, name, phone, email, age, city, status, source, notes, created_at, deleted_at, sf_record_id FROM leads WHERE ${byPhone("phone")} OR ${byEmail("email")} ORDER BY id`),
    q(`SELECT id, name, org, role, phone, email, city, notes, created_at, deleted_at FROM contacts WHERE ${byPhone("phone")} OR ${byEmail("email")} ORDER BY id`),
    q(`SELECT id, event_id, name, role, phone, owner, status, notes, created_at, deleted_at FROM veida_invitees WHERE ${byPhone("phone")} ORDER BY id`),
    q(`SELECT DISTINCT r.id, r.full_name, r.city, r.org, r.created_at FROM msg_recipients r JOIN msg_endpoints e ON e.recipient_id = r.id
       WHERE (e.kind = 'phone' AND ${byPhone("e.value_norm")}) OR (e.kind = 'email' AND ${byEmail("e.value_norm")})`),
    q(`SELECT id, name, email, status, source, consent_source, created_at, unsubscribed_at FROM newsletter_subscribers WHERE ${byEmail("email")}`),
    q(`SELECT id, campaign_id, channel, full_name, phone, email, request_text, status, created_at FROM msg_callbacks WHERE ${byPhone("phone")} OR ${byEmail("email")}`),
    q(`SELECT direction, body, sender_name, created_at FROM whatsapp_messages WHERE ${byPhone("phone")} ORDER BY id DESC LIMIT 200`),
  ])
  const rids = (recipients as any[]).map(r => Number(r.id))
  const consents = rids.length ? await sql`SELECT recipient_id, channel, topic, status, source, form_ref, policy_version, created_at FROM msg_consents WHERE recipient_id = ANY(${rids}::int[]) ORDER BY created_at` : []
  const sent = rids.length ? await sql`SELECT cr.campaign_id, c.name AS campaign, c.channel, cr.status, cr.sent_at FROM msg_campaign_recipients cr JOIN msg_campaigns c ON c.id = cr.campaign_id WHERE cr.recipient_id = ANY(${rids}::int[]) ORDER BY cr.id` : []
  const attIds = (attendees as any[]).map(a => Number(a.id))
  const eventMessages = attIds.length ? await sql`SELECT attendee_id, kind, channel, ok, sent_at FROM event_messages WHERE attendee_id = ANY(${attIds}::bigint[]) ORDER BY id` : []
  const suppressions = await sql`SELECT channel, reason, source, created_at FROM msg_suppressions WHERE value_norm = ANY(${[w.phone, w.email, w.phone && hashValue(w.phone), w.email && hashValue(w.email)].filter(Boolean)}::text[])`
  return {
    generated_at: new Date().toISOString(),
    query: { phone: p.phone || "", email: p.email || "" },
    event_registrations: attendees, leads, contacts, conference_invitees: invitees,
    messaging_recipients: recipients, consents, suppressions, campaign_messages: sent,
    event_messages: eventMessages, newsletter, callbacks, whatsapp_conversation: messages,
  }
}

/**
 * Erases one person: personal details are cleared everywhere the system
 * keeps them, and only a hashed block-list entry remains so they are never
 * messaged again by mistake. Leads already sent to Salesforce must be
 * deleted there separately — the result lists their Salesforce ids.
 */
export async function erasePerson(p: Who, actor: string) {
  const w = who(p)
  if (!w.tail && !w.email) throw new Error("יש להזין טלפון נייד או כתובת מייל תקינים")
  const run = (s: string) => sql.query(s, [w.tail, w.email]).catch(e => { console.error("[privacy] erase", e?.message); return [] as any[] })
  const byPhone = (col: string) => `(right(regexp_replace(COALESCE(${col},''),'\\D','','g'),9) = $1 AND $1 <> '')`
  const byEmail = (col: string) => `(lower(btrim(COALESCE(${col},''))) = $2 AND $2 <> '')`
  const counts: Record<string, number> = {}
  counts.event_registrations = (await run(`UPDATE event_attendees SET name = 'נמחק', phone = '', email = '', registration_answers = '{}'::jsonb, anonymized_at = now()
    WHERE ${byPhone("phone")} OR ${byEmail("email")} RETURNING id`)).length
  const sf = await run(`SELECT sf_record_id FROM leads WHERE (${byPhone("phone")} OR ${byEmail("email")}) AND COALESCE(sf_record_id,'') <> ''`)
  counts.leads = (await run(`UPDATE leads SET name = 'נמחק', phone = '', email = '', notes = '', id_number = NULL, city = NULL, deleted_at = COALESCE(deleted_at, now())
    WHERE ${byPhone("phone")} OR ${byEmail("email")} RETURNING id`)).length
  counts.contacts = (await run(`UPDATE contacts SET name = 'נמחק', phone = '', email = '', notes = '', deleted_at = COALESCE(deleted_at, now())
    WHERE ${byPhone("phone")} OR ${byEmail("email")} RETURNING id`)).length
  counts.conference_invitees = (await run(`UPDATE veida_invitees SET name = 'נמחק', phone = '', notes = '', deleted_at = COALESCE(deleted_at, now()) WHERE ${byPhone("phone")} RETURNING id`)).length
  counts.callbacks = (await run(`UPDATE msg_callbacks SET full_name = 'נמחק', phone = '', email = '', request_text = '' WHERE ${byPhone("phone")} OR ${byEmail("email")} RETURNING id`)).length
  counts.whatsapp_messages = (await run(`DELETE FROM whatsapp_messages WHERE ${byPhone("phone")} RETURNING id`)).length
  counts.newsletter = (await run(`UPDATE newsletter_subscribers SET name = 'נמחק', email = 'erased-' || id || '@invalid', status = 'unsubscribed', unsubscribed_at = COALESCE(unsubscribed_at, now()) WHERE ${byEmail("email")} RETURNING id`)).length
  counts.messaging_recipients = (await run(`DELETE FROM msg_recipients WHERE id IN (SELECT recipient_id FROM msg_endpoints e
    WHERE (e.kind = 'phone' AND ${byPhone("e.value_norm")}) OR (e.kind = 'email' AND ${byEmail("e.value_norm")})) RETURNING id`)).length
  // Plain-text opt-outs become hashes; a hash entry blocks the address from now on.
  for (const v of [w.phone, w.email].filter(Boolean)) {
    await sql`DELETE FROM msg_suppressions WHERE value_norm = ${v}`
    await sql`INSERT INTO msg_suppressions (channel, value_norm, reason, source) VALUES ('all', ${hashValue(v)}, 'manual', ${`מחיקת מידע: ${actor}`}) ON CONFLICT DO NOTHING`
  }
  return { counts, salesforce_ids: (sf as any[]).map(r => r.sf_record_id) }
}
