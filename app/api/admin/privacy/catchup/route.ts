import { NextRequest, NextResponse } from "next/server"
import sql from "@/lib/db"
import { confirmationText, sendRegistrationConfirmation } from "@/lib/event-notify"
import { isSuppressed } from "@/lib/privacy"
import { inSendingHours } from "@/lib/messaging/core"
import { adminOnly, fail, privacyAudit } from "@/lib/privacy-admin"

const TEMPLATE = "catchup-confirmation-v1"

/** Registrants of upcoming events who never got a confirmation — with the exact text they would get. */
async function pending() {
  const rows = await sql`SELECT a.id, a.name, a.phone, a.waitlisted, e.id AS event_id, e.name AS event_name, e.date, e.time, e.location, e.page_design,
      (SELECT g.name FROM event_attendees g WHERE g.companion_of = a.id AND g.declined_at IS NULL ORDER BY g.id LIMIT 1) AS guest
    FROM event_attendees a JOIN events e ON e.id = a.event_id
    WHERE a.companion_of IS NULL AND a.declined_at IS NULL AND a.anonymized_at IS NULL AND COALESCE(a.phone, '') <> ''
      AND e.status NOT IN ('done','cancelled') AND (e.date IS NULL OR e.date >= CURRENT_DATE)
      AND NOT EXISTS (SELECT 1 FROM event_messages m WHERE m.attendee_id = a.id AND m.kind = 'confirmation' AND m.ok)
    ORDER BY e.date NULLS LAST, a.id`
  const out = []
  for (const r of rows as any[]) {
    if (await isSuppressed(r.phone)) continue
    const event = { id: r.event_id, name: r.event_name, date: r.date, time: r.time, location: r.location, page_design: r.page_design }
    out.push({ id: Number(r.id), name: r.name, phone: String(r.phone).replace(/\d(?=\d{3})/g, "•"), event_id: Number(r.event_id), event_name: r.event_name,
      text: confirmationText({ event, attendeeId: Number(r.id), name: r.name, guest: r.guest, waitlisted: !!r.waitlisted }) })
  }
  return out
}

export async function GET(req: NextRequest) {
  const me = await adminOnly(req); if (me instanceof NextResponse) return me
  return NextResponse.json({ pending: await pending(), in_hours: inSendingHours() })
}

/**
 * Sends ONE catch-up confirmation (the page calls this once every 20–40 s, so
 * the bot number never bursts). Only the confirmation for the event they
 * registered to — nothing else is attached.
 */
export async function POST(req: NextRequest) {
  const me = await adminOnly(req); if (me instanceof NextResponse) return me
  if (!inSendingHours()) return fail("שליחה מרוכזת רק בין 10:00 ל-20:00", 409)
  const d = await req.json().catch(() => ({}))
  const id = Number(d.attendee_id)
  const [last] = await sql`SELECT sent_at FROM event_messages WHERE template = ${TEMPLATE} ORDER BY sent_at DESC LIMIT 1`
  if (last && Date.now() - new Date(last.sent_at).getTime() < 18_000) return fail("ממתינים בין הודעה להודעה…", 429)
  const [a] = await sql`SELECT a.id, a.name, a.phone, a.waitlisted, e.id AS event_id, e.name AS event_name, e.date, e.time, e.location, e.page_design,
      (SELECT g.name FROM event_attendees g WHERE g.companion_of = a.id AND g.declined_at IS NULL ORDER BY g.id LIMIT 1) AS guest
    FROM event_attendees a JOIN events e ON e.id = a.event_id
    WHERE a.id = ${id} AND a.companion_of IS NULL AND a.declined_at IS NULL AND a.anonymized_at IS NULL AND e.status NOT IN ('done','cancelled')`
  if (!a) return fail("הנרשם לא נמצא או שההרשמה בוטלה", 404)
  const ok = await sendRegistrationConfirmation({ event: { id: a.event_id, name: a.event_name, date: a.date, time: a.time, location: a.location, page_design: a.page_design },
    attendeeId: Number(a.id), name: a.name, phone: a.phone, guest: a.guest, waitlisted: !!a.waitlisted, template: TEMPLATE })
  await privacyAudit(me, `אישור הרשמה חד-פעמי לנרשם ${a.id} (${a.event_name}): ${ok ? "נשלח" : "נכשל"}`)
  return NextResponse.json({ ok })
}
