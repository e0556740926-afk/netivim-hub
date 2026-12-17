import { NextRequest, NextResponse } from "next/server";
import sql from "@/lib/db";
import { currentUser } from "@/lib/auth-server";
import { hasColumn } from "@/lib/schema";
import { logAudit } from "@/lib/audit";
import { LEAD_MOVERS } from "@/lib/attendee-leads";

/**
 * The registrants page (/admin/attendees, /coord/attendees): every
 * registrant of every event in one list, plus the lookups the page needs.
 * Coordinators have the same event permissions as managers (Nov 2026), so
 * both see everyone; only managers may move registrants into leads
 * (see ./to-leads). Viewers get no personal details.
 */
export async function GET(req: NextRequest) {
  const me = await currentUser(req);
  if (!me) return NextResponse.json({ error: "לא מורשה" }, { status: 401 });
  if (me.role === "viewer") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

  const [hasLead, hasChannel, hasAnon] = await Promise.all([
    hasColumn("event_attendees", "lead_id"),
    hasColumn("event_attendees", "channel_id"),
    hasColumn("event_attendees", "anonymized_at"),
  ]);

  const leadSel = hasLead
    ? `, a.lead_id, a.lead_converted_at, l.coordinator_id AS lead_coordinator_id, COALESCE(lc.name, NULLIF(l.owner_name,'')) AS lead_owner, l.sf_sync_state AS lead_sf_state, l.sf_status AS lead_sf_status`
    : `, NULL::bigint AS lead_id, NULL::timestamptz AS lead_converted_at, NULL::int AS lead_coordinator_id, NULL AS lead_owner, NULL AS lead_sf_state, NULL AS lead_sf_status`;
  const leadJoin = hasLead
    ? ` LEFT JOIN leads l ON l.id = a.lead_id AND l.deleted_at IS NULL LEFT JOIN coordinators lc ON lc.id = l.coordinator_id`
    : "";
  const chSel = hasChannel ? `, ch.name AS channel_name` : `, NULL AS channel_name`;
  const chJoin = hasChannel ? ` LEFT JOIN event_channels ch ON ch.id = a.channel_id` : "";
  const where = hasAnon ? ` WHERE a.anonymized_at IS NULL` : "";

  const [attendees, events, coordinators] = await Promise.all([
    sql.query(`
      SELECT a.id, a.event_id, e.name AS event_name, e.date AS event_date,
             a.name, a.phone, a.email, a.waitlisted, a.checked_in, a.checked_in_at, a.source, a.created_at,
             a.registration_answers, a.registration_fields, a.companion_of, p.name AS companion_of_name,
             a.inviter_id, u.name AS inviter_name, a.declined_at, a.marketing_opt_in
             ${chSel} ${leadSel}
      FROM event_attendees a
      JOIN events e ON e.id = a.event_id
      LEFT JOIN users u ON u.id = a.inviter_id
      LEFT JOIN event_attendees p ON p.id = a.companion_of
      ${chJoin} ${leadJoin}
      ${where}
      ORDER BY a.created_at DESC`),
    sql`SELECT id, name, date, status FROM events ORDER BY date DESC NULLS LAST, id DESC`,
    sql`SELECT id, name, area FROM coordinators ORDER BY name`,
  ]);

  return NextResponse.json({
    attendees,
    events,
    coordinators,
    canMoveToLeads: LEAD_MOVERS.includes(me.role),
  });
}

/** Bulk changes from the registrants page: { ids, checked_in } or { ids, promote: true }. */
export async function PATCH(req: NextRequest) {
  const me = await currentUser(req);
  if (!me || me.role === "viewer") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const d = await req.json();
  const ids: number[] = Array.isArray(d.ids) ? d.ids.map(Number).filter(Boolean) : [];
  if (!ids.length) return NextResponse.json({ error: "לא נבחרו נרשמים" }, { status: 400 });

  let rows: any[];
  if (typeof d.checked_in === "boolean") {
    rows = await sql`UPDATE event_attendees SET checked_in = ${d.checked_in}, checked_in_at = ${d.checked_in ? new Date().toISOString() : null} WHERE id = ANY(${ids}) RETURNING event_id`;
  } else if (d.promote) {
    rows = await sql`UPDATE event_attendees SET waitlisted = false WHERE id = ANY(${ids}) RETURNING event_id`;
  } else {
    return NextResponse.json({ error: "פעולה לא מוכרת" }, { status: 400 });
  }
  if (rows.length) logAudit({ entityType: "event", entityId: Number(rows[0].event_id), action: "update", actorId: me.id, actorName: me.name, actorEmail: me.email,
    summary: `${ids.length} נרשמים: ${typeof d.checked_in === "boolean" ? (d.checked_in ? "סומנה הגעה" : "בוטלה הגעה") : "אושרו מרשימת המתנה"}` });
  return NextResponse.json({ ok: true, count: ids.length });
}

/** Bulk delete: { ids }. Companions of a deleted registrant stay, unlinked. */
export async function DELETE(req: NextRequest) {
  const me = await currentUser(req);
  if (!me || me.role === "viewer") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const d = await req.json();
  const ids: number[] = Array.isArray(d.ids) ? d.ids.map(Number).filter(Boolean) : [];
  if (!ids.length) return NextResponse.json({ error: "לא נבחרו נרשמים" }, { status: 400 });
  const rows = await sql`DELETE FROM event_attendees WHERE id = ANY(${ids}) RETURNING id, name, event_id`;
  if (rows.length) logAudit({ entityType: "event", entityId: Number(rows[0].event_id), action: "delete", actorId: me.id, actorName: me.name, actorEmail: me.email,
    summary: `נמחקו ${rows.length} נרשמים` });
  return NextResponse.json({ ok: true, count: rows.length });
}
