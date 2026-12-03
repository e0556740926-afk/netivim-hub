import { NextRequest, NextResponse } from "next/server"
import sql from "@/lib/db"
import { adminOnly, fail, privacyAudit } from "@/lib/privacy-admin"

const KINDS = ["access", "correct", "delete", "unsubscribe", "other"], STATUSES = ["new", "in_progress", "done", "rejected"]
const clip = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n)

/** Log of access / correction / deletion requests (answer within 30 days). */
export async function GET(req: NextRequest) {
  const me = await adminOnly(req); if (me instanceof NextResponse) return me
  const rows = await sql`SELECT *, received_at + interval '30 days' AS due_at FROM privacy_requests ORDER BY (status IN ('new','in_progress')) DESC, received_at DESC LIMIT 200`
  return NextResponse.json({ requests: rows })
}
export async function POST(req: NextRequest) {
  const me = await adminOnly(req); if (me instanceof NextResponse) return me
  const d = await req.json().catch(() => ({}))
  if (!KINDS.includes(d.kind)) return fail("יש לבחור סוג בקשה")
  if (!clip(d.phone, 30) && !clip(d.email, 200)) return fail("יש להזין טלפון או מייל של הפונה")
  const [r] = await sql`INSERT INTO privacy_requests (name, phone, email, kind, notes, created_by, received_at)
    VALUES (${clip(d.name, 120)}, ${clip(d.phone, 30)}, ${clip(d.email, 200)}, ${d.kind}, ${clip(d.notes, 2000)}, ${me.name || ""}, ${d.received_at ? new Date(d.received_at).toISOString() : new Date().toISOString()}) RETURNING *`
  await privacyAudit(me, `בקשה חדשה #${r.id} (${d.kind})`)
  return NextResponse.json({ request: r }, { status: 201 })
}
export async function PATCH(req: NextRequest) {
  const me = await adminOnly(req); if (me instanceof NextResponse) return me
  const d = await req.json().catch(() => ({}))
  const id = Number(d.id)
  if (!id) return fail("בקשה לא נמצאה", 404)
  if (d.status !== undefined && !STATUSES.includes(d.status)) return fail("סטטוס לא מוכר")
  const closing = d.status === "done" || d.status === "rejected"
  const [r] = await sql`UPDATE privacy_requests SET status = COALESCE(${d.status ?? null}, status), notes = COALESCE(${d.notes !== undefined ? clip(d.notes, 4000) : null}, notes),
      handled_by = ${me.name || ""}, closed_at = CASE WHEN ${closing} THEN COALESCE(closed_at, now()) WHEN ${d.status ?? null}::text IS NOT NULL THEN NULL ELSE closed_at END
    WHERE id = ${id} RETURNING *`
  if (!r) return fail("בקשה לא נמצאה", 404)
  await privacyAudit(me, `בקשה #${id} עודכנה${d.status ? ` → ${d.status}` : ""}`)
  return NextResponse.json({ request: r })
}
