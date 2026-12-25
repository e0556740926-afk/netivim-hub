// I/O of the partners bot: sessions, partner contacts, referrals and the
// WhatsApp messages around them (to the partner, the coordinator, the office).
// Every notification is best-effort and never throws.
import sql from "@/lib/db";
import { hasColumn } from "@/lib/schema";
import { logAudit } from "@/lib/audit";
import { isSuppressed } from "@/lib/privacy";
import { createLead } from "@/lib/leads-create";
import { districtForCity } from "@/lib/districts";
import { sendWhatsApp } from "@/lib/whatsapp";
import { cloudEnabled, cloudSend, cloudTo, buttonsPayloadCloud, listPayloadCloud } from "@/lib/wa-cloud";
import { inWindow, sendTemplate, waNotify } from "@/lib/wa-transport";
import { tpl } from "@/lib/wa-templates";
import { renderAsText } from "./render";
import { getBotSettings, supportPhone } from "./settings";
import type { BotUser } from "./bot";
import { isFlowState, type Coordinator, type Partner, type PartnerDeps, type PartnerDraft, type PartnerReply, type ReferralRow } from "./partner-bot";
import { coordinatorForCity, stageOf, STAGE_LABEL, type PartnerStage } from "./partner-parse";

const tailOf = (phoneKey: string) => String(phoneKey || "").replace(/\D/g, "").slice(-9);
const phoneOut = (p: string) => String(p || "").replace(/^\+?972/, "0").replace(/^(\d{3})(\d{7})$/, "$1-$2");
const first = (n: string) => String(n || "").trim().split(/\s+/)[0] || "";

let tablesReady: boolean | null = null;
/** partner_sessions + partner_referrals exist (the migration ran). */
export async function partnerTablesReady(): Promise<boolean> {
  if (tablesReady) return true;
  try {
    const [r] = await sql`SELECT to_regclass('partner_sessions') IS NOT NULL AND to_regclass('partner_referrals') IS NOT NULL AS ok`;
    tablesReady = !!r?.ok;
    return tablesReady;
  } catch { return false; }
}

/** The number is in the middle of joining / referring / picking a track (last 30 minutes). */
export async function partnerFlowActive(phoneKey: string): Promise<boolean> {
  if (!(await partnerTablesReady())) return false;
  try {
    const [r] = await sql`SELECT state FROM partner_sessions WHERE phone_tail = ${tailOf(phoneKey)} AND updated_at > now() - interval '30 minutes' LIMIT 1`;
    return !!r && isFlowState(r.state);
  } catch { return false; }
}

function partnerOf(r: any, active: boolean): Partner {
  return { id: Number(r.id), name: r.name || "", role: r.role || "", org: r.org || "", city: r.city || "", email: r.email || "", phone: r.phone || "", coordinatorId: r.coordinator_id != null ? Number(r.coordinator_id) : null, active };
}

/** Invited to the Netivim conference (on the invitee board) — these get the bot right away. */
export async function isConferenceInvitee(phoneKey: string): Promise<boolean> {
  try {
    const [r] = await sql`SELECT 1 AS x FROM veida_invitees WHERE deleted_at IS NULL
      AND right(regexp_replace(COALESCE(phone,''), '\\D', '', 'g'), 9) = ${tailOf(phoneKey)} LIMIT 1`;
    return !!r;
  } catch { return false; }
}

/**
 * A partner contact by WhatsApp number (type = partner, not deleted).
 * active = invited to the conference, or approved by the coordinator (contacts.partner_status = 'active').
 */
export async function findPartnerByPhone(phoneKey: string): Promise<Partner | null> {
  try {
    const hasStatus = await hasColumn("contacts", "partner_status");
    const [r] = hasStatus
      ? await sql`SELECT id, name, role, org, city, email, phone, coordinator_id, partner_status FROM contacts
          WHERE type = 'partner' AND deleted_at IS NULL AND right(regexp_replace(COALESCE(phone,''), '\\D', '', 'g'), 9) = ${tailOf(phoneKey)}
          ORDER BY id DESC LIMIT 1`
      : await sql`SELECT id, name, role, org, city, email, phone, coordinator_id FROM contacts
          WHERE type = 'partner' AND deleted_at IS NULL AND right(regexp_replace(COALESCE(phone,''), '\\D', '', 'g'), 9) = ${tailOf(phoneKey)}
          ORDER BY id DESC LIMIT 1`;
    if (!r) return null;
    const active = r.partner_status === "active" || (await isConferenceInvitee(phoneKey));
    return partnerOf(r, active);
  } catch { return null; }
}

async function coordinatorRows(): Promise<(Coordinator & { area: string })[]> {
  const rows = await sql`SELECT c.id, c.name, c.area, COALESCE(NULLIF(c.phone,''), u.phone, '') AS phone
    FROM coordinators c LEFT JOIN users u ON u.id = c.user_id
    WHERE u.id IS NULL OR COALESCE(u.status,'active') = 'active' ORDER BY c.id`;
  return rows.map((r: any) => ({ id: Number(r.id), name: String(r.name || "").trim(), area: r.area || "", phone: r.phone || "" }));
}

export async function coordinatorById(id: number | null, city?: string): Promise<Coordinator | null> {
  try {
    const all = await coordinatorRows();
    if (id) { const c = all.find(x => x.id === id); if (c) return c; }
    return city ? coordinatorForCity(city, all) : null;
  } catch { return null; }
}

/** A button message inside the 24h window; outside it (or on Green API) the template / numbered text. */
async function notifyWithButtons(phone: string, text: string, buttons: { id: string; label: string }[], t: { name: string; params: string[]; quickReplies?: string[] }, textFallback: string) {
  try {
    if (cloudEnabled()) {
      const to = cloudTo(phone);
      if (!to) return false;
      if (await inWindow(sql as any, to)) {
        const r = await cloudSend(buttonsPayloadCloud(to, text, buttons));
        if (r.ok) return true;
      }
      const s = await sendTemplate(to, t.name, { params: t.params, quickReplies: t.quickReplies });
      if (s.ok) return true;
      const f = await waNotify(sql as any, phone, `${text}\n\n${textFallback}`);
      return f.ok;
    }
    const r = await sendWhatsApp(phone, `${text}\n\n${textFallback}`);
    return !!r.ok;
  } catch (e) { console.error("[partner] notify", e instanceof Error ? e.message : e); return false; }
}

async function officePhone() { try { return await supportPhone(await getBotSettings()); } catch { return ""; } }

/** The partner's next contact when there's no coordinator: the bot's support number. */
async function notifyOffice(text: string, t?: { name: string; params: string[] }) {
  const phone = await officePhone();
  if (!phone) return false;
  try { const r = await waNotify(sql as any, phone, text, t); return r.ok; } catch { return false; }
}

async function partnerLeadSource(): Promise<number | null> {
  try {
    const [r] = await sql`SELECT id FROM lead_sources WHERE slug = 'partners' LIMIT 1`;
    return r ? Number(r.id) : null;
  } catch { return null; }
}
async function botChannel(): Promise<number | null> {
  try {
    const [r] = await sql`SELECT id FROM arrival_channels WHERE label = 'בוט וואטסאפ' LIMIT 1`;
    return r ? Number(r.id) : null;
  } catch { return null; }
}

/** Sends one reply to the partner (inside the window: buttons / a list; else numbered text). */
export async function sendPartnerReply(phoneKey: string, r: PartnerReply): Promise<{ ok: boolean; id?: string }> {
  try {
    if (cloudEnabled()) {
      const to = cloudTo(phoneKey);
      if (to && r.list && r.list.rows.length) {
        const res = await cloudSend(listPayloadCloud(to, r.text, r.list.button, r.list.rows));
        if (res.ok) return { ok: true, id: res.id };
      } else if (to && r.buttons?.length) {
        const res = await cloudSend(buttonsPayloadCloud(to, r.text, r.buttons, r.footer));
        if (res.ok) return { ok: true, id: res.id };
      }
    }
    const res = await sendWhatsApp(phoneKey, renderAsText(r));
    return { ok: !!res.ok, id: (res as any).id };
  } catch (e) {
    console.error("[partner] send", e instanceof Error ? e.message : e);
    return { ok: false };
  }
}

export function makePartnerDeps(phoneKey: string): PartnerDeps {
  const tail = tailOf(phoneKey);
  return {
    now: () => new Date(),
    async getSession() {
      const [r] = await sql`SELECT state, draft, updated_at FROM partner_sessions WHERE phone_tail = ${tail} LIMIT 1`;
      return r ? { state: r.state, draft: r.draft || {}, updatedAt: new Date(r.updated_at).getTime() } : null;
    },
    async setSession(state: string, draft: PartnerDraft, contactId: number | null) {
      await sql`INSERT INTO partner_sessions (phone_tail, contact_id, state, draft, updated_at)
        VALUES (${tail}, ${contactId}, ${state}, ${JSON.stringify(draft)}::jsonb, now())
        ON CONFLICT (phone_tail) DO UPDATE SET state = EXCLUDED.state, draft = EXCLUDED.draft,
          contact_id = COALESCE(EXCLUDED.contact_id, partner_sessions.contact_id), updated_at = now()`;
    },
    findPartner: () => findPartnerByPhone(phoneKey),
    coordinator: (id, city) => coordinatorById(id, city),
    async office() { return { name: "צוות נתיבים", phone: await officePhone() }; },
    async savePartner(j) {
      const all = await coordinatorRows().catch(() => []);
      const coord = coordinatorForCity(j.city, all);
      const district = districtForCity(j.city);
      const phone = "0" + tail;
      const [hasAddress, hasJoined, hasStatus] = await Promise.all([hasColumn("contacts", "address"), hasColumn("contacts", "joined_via"), hasColumn("contacts", "partner_status")]);
      const invited = await isConferenceInvitee(phoneKey);
      const note = `הצטרף לשותפי נתיבים דרך בוט הוואטסאפ${j.address && j.address !== j.city ? ` · כתובת: ${j.address}` : ""}`;
      // The same number may already be a contact (any type): it becomes a partner, its details refreshed.
      const [existing] = await sql`SELECT id, coordinator_id, notes FROM contacts WHERE deleted_at IS NULL
        AND right(regexp_replace(COALESCE(phone,''), '\\D', '', 'g'), 9) = ${tail} ORDER BY id DESC LIMIT 1`;
      let row: any;
      if (existing) {
        const coordId = existing.coordinator_id ?? coord?.id ?? null;
        [row] = await sql`UPDATE contacts SET type = 'partner', name = ${j.name}, role = ${j.role}, org = ${j.org},
          email = COALESCE(NULLIF(${j.email}, ''), email), city = COALESCE(NULLIF(${j.city}, ''), city),
          district = COALESCE(NULLIF(${district}, ''), district), coordinator_id = ${coordId},
          owner = COALESCE((SELECT name FROM coordinators WHERE id = ${coordId}), owner),
          notes = CASE WHEN position('שותפי נתיבים' in COALESCE(notes,'')) > 0 THEN notes ELSE trim(both E'\\n' from COALESCE(notes,'') || E'\\n' || ${note}) END
          WHERE id = ${existing.id} RETURNING *`;
      } else {
        [row] = await sql`INSERT INTO contacts (coordinator_id, owner, name, org, role, phone, email, type, status, potential, notes, city, district)
          VALUES (${coord?.id ?? null}, ${coord?.name || ""}, ${j.name}, ${j.org}, ${j.role}, ${phone}, ${j.email}, 'partner', 'initial', 1, ${note}, ${j.city}, ${district})
          RETURNING *`;
      }
      if (hasAddress && j.address) await sql`UPDATE contacts SET address = ${j.address} WHERE id = ${row.id}`.catch(() => {});
      if (hasJoined) await sql`UPDATE contacts SET joined_via = 'whatsapp_bot', joined_at = COALESCE(joined_at, now()) WHERE id = ${row.id}`.catch(() => {});
      // Conference invitees are in at once; everyone else waits for the coordinator (an approval stays).
      const status = invited || row.partner_status === "active" ? "active" : "pending";
      if (hasStatus) await sql`UPDATE contacts SET partner_status = ${status} WHERE id = ${row.id}`.catch(() => {});
      logAudit({ entityType: "contact", entityId: row.id, action: existing ? "update" : "create", actorName: "בוט שותפים", summary: `הצטרף לשותפי נתיבים: ${j.name}${status === "pending" ? " (ממתין לאישור רכז)" : ""}` });
      return partnerOf(row, status === "active");
    },
    async notifyNewPartner(p, c) {
      if (!p.active) {
        const body = `🤝 *שותף חדש ממתין לאישורך* #${p.id}\n\n*${p.name}*\n${[p.role, p.org].filter(Boolean).join(", ") || "—"}\n📍 ${p.city || "—"}\n📞 ${phoneOut(p.phone)}\n\nצור איתו קשר, ואחרי השיחה אשר כדי לפתוח לו את הבוט.${c ? "" : "\n(לא נמצא רכז לאזור.)"}`;
        const t = tpl("partner_pending", [p.name, [p.role, p.org].filter(Boolean).join(", "), p.city, phoneOut(p.phone)], [`pp_ok:${p.id}`]);
        const to = c?.phone || await officePhone();
        if (to) await notifyWithButtons(to, body, [{ id: `pp_ok:${p.id}`, label: "✅ אשר כשותף" }], t, `לאישור השב: *אשר שותף ${p.id}*`);
        return;
      }
      const body = `🤝 *שותף חדש הצטרף*\n\n*${p.name}*\n${[p.role, p.org].filter(Boolean).join(", ") || "—"}\n📍 ${p.city || "—"}\n📞 ${phoneOut(p.phone)}\n\n${c ? "השותף שויך אליך. כדאי ליצור איתו קשר ולהכיר." : "לא נמצא רכז לאזור – כדאי לשייך במערכת (אנשי קשר)."}`;
      const t = tpl("partner_joined", [p.name, [p.role, p.org].filter(Boolean).join(", "), p.city, phoneOut(p.phone)]);
      if (c?.phone) { try { await waNotify(sql as any, c.phone, body, t); } catch { /* best-effort */ } }
      else await notifyOffice(body, t);
    },
    async createReferral(p, r, coordinatorId) {
      const [row] = await sql`INSERT INTO partner_referrals (partner_contact_id, coordinator_id, name, phone, city, age, notes, status)
        VALUES (${p.id}, ${coordinatorId}, ${r.name}, ${r.phone}, ${r.city}, ${r.age}, ${r.notes}, 'pending') RETURNING id`;
      return Number(row.id);
    },
    async notifyReferral(id, p, r, c) {
      const who = `${p.name}${p.role || p.org ? ` (${[p.role, p.org].filter(Boolean).join(", ")})` : ""}`;
      const where = [r.city, r.age ? `בן ${r.age}` : ""].filter(Boolean).join(" · ") || "—";
      const body = `🤝 *הפניה משותף נתיבים* #${id}\n\n${who} הפנה אליך בחור:\n*${r.name}* · ${phoneOut(r.phone)}\n📍 ${where}${r.notes ? `\n📝 ${r.notes}` : ""}\n\nלהכניס אותו כליד במערכת?`;
      const buttons = [{ id: `pref_ok:${id}`, label: "✅ אשר והכנס" }, { id: `pref_no:${id}`, label: "לא רלוונטי" }];
      const t = tpl("partner_referral", [who, r.name, phoneOut(r.phone), where, r.notes || "—"], [`pref_ok:${id}`, `pref_no:${id}`]);
      const fallback = `לאישור השב: *אשר ${id}*\nאם לא רלוונטי: *לא רלוונטי ${id}*`;
      const to = c?.phone || await officePhone();
      if (to) await notifyWithButtons(to, body, buttons, t, fallback);
    },
    async listReferrals(partnerId) {
      const rows = await sql`SELECT r.id, r.name, r.status, r.created_at, l.sf_status FROM partner_referrals r
        LEFT JOIN leads l ON l.id = r.lead_id WHERE r.partner_contact_id = ${partnerId} ORDER BY r.id DESC LIMIT 50`;
      return rows.map((r: any): ReferralRow => ({ id: Number(r.id), name: r.name, status: r.status, sfStatus: r.sf_status || null, createdAt: new Date(r.created_at).toISOString() }));
    },
    async forwardQuestion(p, c, question) {
      const body = `❓ *שאלה משותף נתיבים*\n\n${p.name}${p.org ? ` (${p.org})` : ""} שאל בבוט:\n"${question.slice(0, 600)}"\n\nהבוט לא מצא תשובה בחומר. אפשר לענות לו ישירות: ${phoneOut(p.phone)}`;
      if (c?.phone) { try { return (await waNotify(sql as any, c.phone, body)).ok; } catch { return false; } }
      return notifyOffice(body);
    },
  };
}

/**
 * The coordinator (or a manager) approves a partner who joined and is
 * waiting: the bot opens for them, and they get a message saying so.
 */
export async function approvePartner(user: BotUser, contactId: number): Promise<string> {
  if (!(await hasColumn("contacts", "partner_status"))) return "האישור עוד לא מופעל במערכת.";
  const [c] = await sql`SELECT id, name, phone, coordinator_id, partner_status FROM contacts WHERE id = ${contactId} AND type = 'partner' AND deleted_at IS NULL LIMIT 1`;
  if (!c) return `לא מצאתי שותף מספר ${contactId}.`;
  if (user.role !== "admin" && !(user.coordinator_id && Number(c.coordinator_id) === Number(user.coordinator_id)))
    return "השותף הזה משויך לרכז אחר.";
  if (c.partner_status === "active") return `${c.name} כבר מאושר ✓`;
  await sql`UPDATE contacts SET partner_status = 'active', status = CASE WHEN status IN ('initial','cold') THEN 'active' ELSE status END WHERE id = ${contactId}`;
  logAudit({ entityType: "contact", entityId: contactId, action: "update", actorId: user.id, actorName: user.name, summary: `אושר כשותף נתיבים: ${c.name}` });
  if (c.phone && !(await isSuppressed(c.phone))) {
    const text = `✅ *הבוט של שותפי נתיבים נפתח לך*\n\nשלום ${first(c.name)}, ${user.name} אישר את ההצטרפות שלך.\nמעכשיו אפשר לקבל כאן מידע על המסלולים, להפנות בחורים ולעקוב אחריהם.\n\nכתוב *תפריט* כדי להתחיל.`;
    try { await waNotify(sql as any, c.phone, text, tpl("partner_approved", [first(c.name) || c.name, user.name], ["p_menu"])); } catch { /* best-effort */ }
  }
  return `✅ ${c.name} אושר כשותף, והבוט נפתח לו. הוא קיבל הודעה.`;
}

/** Tells the partner where a referral stands (and remembers the stage, so the daily check doesn't repeat it). */
export async function notifyPartnerStage(referralId: number, stage: PartnerStage, extra = "") {
  try {
    const [r] = await sql`SELECT r.name, c.phone FROM partner_referrals r JOIN contacts c ON c.id = r.partner_contact_id WHERE r.id = ${referralId} LIMIT 1`;
    if (!r?.phone) return;
    if (await isSuppressed(r.phone)) { await sql`UPDATE partner_referrals SET notified_stage = ${stage} WHERE id = ${referralId}`; return; }
    const text = `📬 *עדכון על בחור שהפנית*\n\n*${r.name}*: ${STAGE_LABEL[stage]}${extra ? `\n${extra}` : ""}\n\nלכל הבחורים שהפנית כתוב *הלידים שלי*.`;
    await waNotify(sql as any, r.phone, text, tpl("partner_lead_update", [r.name, STAGE_LABEL[stage] + (extra ? ` – ${extra}` : "")], ["p_my"]));
    await sql`UPDATE partner_referrals SET notified_stage = ${stage}, updated_at = now() WHERE id = ${referralId}`;
  } catch (e) { console.error("[partner] stage notify", e instanceof Error ? e.message : e); }
}

/**
 * The coordinator (or a manager) answered a referral: approve → a real lead
 * (coordinator, referring partner, Salesforce); not relevant → closed. The
 * partner hears about it either way. Returns the reply to the coordinator.
 */
export async function decideReferral(user: BotUser & { phone?: string }, id: number, ok: boolean): Promise<string> {
  if (!(await partnerTablesReady())) return "ההפניות עוד לא מופעלות במערכת.";
  const [ref] = await sql`SELECT r.*, c.name AS partner_name, c.role AS partner_role, c.org AS partner_org
    FROM partner_referrals r JOIN contacts c ON c.id = r.partner_contact_id WHERE r.id = ${id} LIMIT 1`;
  if (!ref) return `לא מצאתי הפניה מספר ${id}.`;
  const isAdmin = user.role === "admin";
  if (!isAdmin && !(user.coordinator_id && Number(ref.coordinator_id) === Number(user.coordinator_id)))
    return "ההפניה הזו משויכת לרכז אחר.";
  if (ref.status !== "pending") {
    return ref.status === "approved" ? `ההפניה של ${ref.name} כבר אושרה ונכנסה כליד ✓` : `ההפניה של ${ref.name} כבר סומנה כלא רלוונטית.`;
  }
  // Claim it first, so a double tap can't create two leads.
  const [claimed] = await sql`UPDATE partner_referrals SET status = ${ok ? "approving" : "rejected"}, decided_by = ${user.id}, decided_at = now(), updated_at = now()
    WHERE id = ${id} AND status = 'pending' RETURNING id`;
  if (!claimed) return "ההפניה כבר טופלה.";
  if (!ok) {
    logAudit({ entityType: "partner_referral", entityId: id, action: "update", actorId: user.id, actorName: user.name, summary: `הפניה משותף סומנה כלא רלוונטית: ${ref.name}` });
    await notifyPartnerStage(id, "rejected", "תודה רבה על ההפניה 🙏");
    return `סומן כלא רלוונטי: ${ref.name}. השותף (${first(ref.partner_name)}) קיבל עדכון.`;
  }
  try {
    const coordinatorId = ref.coordinator_id ?? user.coordinator_id ?? null;
    const partnerLine = `${ref.partner_name}${ref.partner_role || ref.partner_org ? ` (${[ref.partner_role, ref.partner_org].filter(Boolean).join(", ")})` : ""}`;
    const [source, channel] = await Promise.all([partnerLeadSource(), botChannel()]);
    const { lead } = await createLead({
      name: ref.name, phone: ref.phone, city: ref.city || "", age: ref.age || null,
      coordinator_id: coordinatorId, contact_id: Number(ref.partner_contact_id),
      source: "manual", campaign: "שותפי נתיבים", medium: "שותף",
      notes: `שותפי נתיבים: הפניה מ${partnerLine}${ref.notes ? `\n${ref.notes}` : ""}`,
      lead_source_id: source, arrival_channel_id: channel,
    }, { id: user.id, name: user.name });
    await sql`UPDATE partner_referrals SET status = 'approved', lead_id = ${lead?.id ?? null}, updated_at = now() WHERE id = ${id}`;
    await notifyPartnerStage(id, "received", "הרכז אישר, והבחור עובר ליועץ של נתיבים.");
    return `✅ ${ref.name} נכנס כליד${lead?.id ? ` (#${lead.id})` : ""} ונשלח לסילפורס. השותף (${first(ref.partner_name)}) קיבל עדכון.`;
  } catch (e) {
    console.error("[partner] approve", e);
    await sql`UPDATE partner_referrals SET status = 'pending', updated_at = now() WHERE id = ${id} AND status = 'approving'`.catch(() => {});
    return "משהו השתבש בהכנסת הליד 😕 נסו שוב בעוד רגע.";
  }
}

export { stageOf };
