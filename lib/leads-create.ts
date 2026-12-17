import sql from "@/lib/db";
import { sendEmail, newLeadEmail } from "@/lib/email";
import { sendPush } from "@/lib/push";
import { sendWhatsApp, newLeadMsg, newLeadTpl } from "@/lib/whatsapp";
import { hasColumn } from "@/lib/schema";
import { logAudit } from "@/lib/audit";
import { sendToLeadScenario, LEAD_WEBHOOK_URL, type LeadScenarioResult } from "@/lib/silfrus";
import { recordSync } from "@/lib/salesforce-push";

export type Actor = { id?: number; name?: string; email?: string } | null;

/**
 * The one lead-creation pipeline: duplicate check, insert (adapting to
 * optional columns), audit, owner notification for link leads, and the
 * Silfrus (Salesforce) sync. Used by POST /api/leads and the WhatsApp bot.
 */
export async function createLead(d: any, me: Actor): Promise<{ lead?: any; duplicate?: { id: number; name: string } }> {
  // No duplicate blocking (decided 17.12.2026): a lead that already exists
  // here or in Salesforce is entered again. The Make scenario opens a new
  // "תהליך ייעוץ" on the existing Salesforce contact (or a new contact +
  // process) and answers with the process id, which is stored on the lead
  // below so the daily status sync keeps working. If Make can't be reached
  // the lead is still saved (best-effort; the daily status sync links it later).
  const toSalesforce = d.source === "link" || d.source === "manual";
  let sfResult: LeadScenarioResult | null = null;
  if (toSalesforce && LEAD_WEBHOOK_URL) {
    try {
      // "ערוץ מקור" = whoever entered the lead: the logged-in user, or the owner of the link it came through.
      let sender = d.source === "manual" ? (me?.name || d.owner_name || "") : (d.owner_name || "");
      if (!sender && d.coordinator_id) {
        const cr = await sql`SELECT name FROM coordinators WHERE id=${d.coordinator_id} LIMIT 1`;
        sender = (cr[0] as any)?.name || "";
      }
      const [firstName, ...rest] = String(d.name || "").trim().split(/\s+/);
      // Campaign = the event the lead came from (both categories reach Salesforce: source "מערכת שטח" + this campaign).
      let campaign = String(d.campaign || "");
      if (!campaign && d.event_id) {
        try { const [ev] = await sql`SELECT name FROM events WHERE id=${d.event_id} LIMIT 1`; campaign = (ev as any)?.name || ""; } catch { /* best-effort */ }
      }
      const r = await sendToLeadScenario({
        firstName: firstName || d.name || "", lastName: rest.join(" "),
        phone: d.phone, email: d.email || "", idNumber: d.id_number || "",
        age: d.age || "", city: d.city || "", notes: d.notes || "", ownerName: sender,
        campaign, medium: d.medium || (d.event_id ? "אירוע" : ""),
      });
      sfResult = r; // an old-style {exists:true} answer is saved and shown as "exists" — never blocks

    } catch (e) { console.error("[silfrus check]", e); sfResult = { ok: false, reason: String(e) }; }
  } else if (toSalesforce) {
    // No scenario configured — still save the lead, but flag it so it can be re-sent from the leads screen.
    sfResult = { ok: false, reason: "החיבור לסילפרוס (SF_LEAD_WEBHOOK_URL) לא מוגדר" };
  }

  const [hasId, hasOwnerCol, hasEmail, hasIsParent, hasLeadSource, hasArrivalChannel, hasContact] = await Promise.all([
    hasColumn("leads", "id_number"),
    hasColumn("leads", "owner_name"),
    hasColumn("leads", "email"),
    hasColumn("leads", "is_parent"),
    hasColumn("leads", "lead_source_id"),
    hasColumn("leads", "arrival_channel_id"),
    hasColumn("leads", "contact_id"),
  ]);

  // Build the insert from whichever optional columns actually exist,
  // so a pending migration cannot break lead creation.
  const cols = ["coordinator_id","name","phone","city","age","interest","source","status","event_id","notes"];
  const vals: any[] = [d.coordinator_id||null, d.name, d.phone, d.city||'', d.age||null,
                       d.interest||'training', d.source||'manual', 'new', d.event_id||null, d.notes||''];
  if (hasId)       { cols.push("id_number");  vals.push(d.id_number||''); }
  // owner_name = the manager whose personal link brought the lead in
  // (coordinator leads carry coordinator_id instead). Leads are not
  // managed here — they're entered and passed on to Salesforce.
  if (hasOwnerCol) { cols.push("owner_name"); vals.push(d.owner_name || ""); }
  if (hasEmail)    { cols.push("email");      vals.push(d.email||''); }
  if (hasIsParent) { cols.push("is_parent");  vals.push(!!d.is_parent); }
  if (hasLeadSource && d.lead_source_id) { cols.push("lead_source_id"); vals.push(d.lead_source_id); }
  if (hasArrivalChannel && d.arrival_channel_id) { cols.push("arrival_channel_id"); vals.push(d.arrival_channel_id); }
  // Referring contact/partner (optional) — surfaces under that contact's card as "לידים משויכים".
  if (hasContact && d.contact_id) { cols.push("contact_id"); vals.push(Number(d.contact_id)); }

  const placeholders = vals.map((_, i) => `$${i + 1}`).join(", ");
  const text = `INSERT INTO leads (${cols.join(", ")}) VALUES (${placeholders}) RETURNING *`;
  const rows = await sql.query(text, vals);
  logAudit({ entityType:"lead", entityId:rows[0].id, action:"create", actorId: me?.id, actorName:me?.name, actorEmail:me?.email, summary:`נוצר: ${d.name}` });

  // Notify whoever owns the public link the lead came through —
  // a coordinator (via coordinator_id) or, now that managers have
  // personal links too, an admin (via owner_name).
  if (d.source === "link" && (d.coordinator_id || d.owner_name)) {
    try {
      let target: { name?: string; email?: string; phone?: string } | undefined;
      if (d.coordinator_id) {
        const cr = await sql`
          SELECT c.name, u.email, COALESCE(c.phone, u.phone) as phone FROM coordinators c
          JOIN users u ON u.id = c.user_id
          WHERE c.id = ${d.coordinator_id} LIMIT 1`;
        target = cr[0] as any;
      } else if (d.owner_name) {
        const ur = await sql`SELECT name, email, phone FROM users WHERE name=${d.owner_name} AND role='admin' LIMIT 1`;
        target = ur[0] as any;
      }
      const p = { coordName: target?.name || "", leadName: d.name, leadPhone: d.phone, leadAge: d.age };
      if (target?.email) {
        const { subject, html } = newLeadEmail(p);
        await sendEmail({ to: target.email, subject, html });
        await sendPush(target.email, { title: "⭐ ליד חדש", body: `${d.name} · ${d.phone}`, url: "/coord/leads" });
      }
      if (target?.phone) await sendWhatsApp(target.phone, newLeadMsg(p), newLeadTpl(p));
    } catch (e) { console.error("[notify lead]", e); }
  }

  // Record whether it reached Salesforce (ok / pending / failed) — failures show in the leads screen with a re-send button.
  if (sfResult) {
    const state = await recordSync(rows[0].id, sfResult);
    if (sfResult.sfId) rows[0].sf_record_id = sfResult.sfId;
    if (state) rows[0].sf_sync_state = state;
  }

  return { lead: rows[0] };
}
