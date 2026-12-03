import { NextRequest, NextResponse } from "next/server"
import sql from "@/lib/db"
import { erasePerson, exportPerson, stopEverywhere } from "@/lib/privacy"
import { adminOnly, fail, privacyAudit } from "@/lib/privacy-admin"

/**
 * One person, by phone and/or email:
 *  {action:"export"} → everything the system holds (JSON)
 *  {action:"stop"}   → remove from every mailing
 *  {action:"erase", confirm:"מחיקה"} → clear personal details everywhere, keep a hashed block entry
 * Optional request_id closes the matching privacy request.
 */
export async function POST(req: NextRequest) {
  const me = await adminOnly(req); if (me instanceof NextResponse) return me
  const d = await req.json().catch(() => ({}))
  const who = { phone: String(d.phone || "").trim(), email: String(d.email || "").trim() }
  const label = [who.phone, who.email].filter(Boolean).join(" / ")
  try {
    if (d.action === "export") {
      const data = await exportPerson(who)
      await privacyAudit(me, `ייצוא מידע על אדם (${label})`, "view")
      return NextResponse.json({ data })
    }
    if (d.action === "stop") {
      const done = await stopEverywhere(who, me.name || "מנהל")
      if (!done.length) return fail("יש להזין טלפון נייד או מייל תקינים")
      await privacyAudit(me, `הסרה מכל הדיוורים (${label})`)
      return NextResponse.json({ ok: true })
    }
    if (d.action === "erase") {
      if (d.confirm !== "מחיקה") return fail("לאישור המחיקה יש להקליד: מחיקה")
      const r = await erasePerson(who, me.name || "מנהל")
      await privacyAudit(me, `מחיקת אדם (${label}): ${Object.entries(r.counts).filter(([, n]) => n).map(([k, n]) => `${k}=${n}`).join(", ") || "לא נמצא מידע"}`, "delete")
      if (Number(d.request_id) > 0) await sql`UPDATE privacy_requests SET status = 'done', closed_at = now(), handled_by = ${me.name || ""}, notes = notes || ${"\nבוצעה מחיקה " + new Date().toISOString().slice(0, 10)} WHERE id = ${Number(d.request_id)}`
      return NextResponse.json(r)
    }
    return fail("פעולה לא מוכרת")
  } catch (e) { return fail(e instanceof Error ? e.message : "הפעולה נכשלה") }
}
