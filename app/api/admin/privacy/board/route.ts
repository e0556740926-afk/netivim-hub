import { NextRequest, NextResponse } from "next/server"
import { randomBytes, randomInt } from "crypto"
import sql from "@/lib/db"
import { codeHash } from "@/lib/veida-board-server"
import { adminOnly, fail, privacyAudit } from "@/lib/privacy-admin"

/**
 * Conference invitee board: set a new access code (shown once), an expiry,
 * and optionally replace the link itself (the old link stops working).
 */
export async function POST(req: NextRequest) {
  const me = await adminOnly(req); if (me instanceof NextResponse) return me
  const d = await req.json().catch(() => ({}))
  const eventId = Number(d.event_id)
  const [b] = await sql`SELECT token FROM veida_boards WHERE event_id = ${eventId} ORDER BY created_at DESC LIMIT 1`
  if (!b) return fail("לא נמצא לוח מוזמנים לאירוע", 404)
  const expires = d.expires_at ? new Date(d.expires_at) : null
  if (expires && (isNaN(+expires) || +expires < Date.now())) return fail("יש לבחור תאריך תפוגה עתידי")
  let token = String(b.token)
  if (d.rotate_link === true) {
    const fresh = randomBytes(24).toString("hex")
    await sql`UPDATE veida_boards SET token = ${fresh} WHERE token = ${token}`
    token = fresh
  }
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0")
  await sql`UPDATE veida_boards SET access_code_hash = ${codeHash(token, code)}, code_set_at = now(), code_failures = 0,
      expires_at = ${expires ? expires.toISOString() : null} WHERE token = ${token}`
  await privacyAudit(me, `קוד גישה חדש ללוח המוזמנים (אירוע ${eventId})${d.rotate_link ? " + קישור חדש" : ""}`)
  const origin = (process.env.NEXTAUTH_URL || req.nextUrl.origin).replace(/\/$/, "")
  return NextResponse.json({ code, link: `${origin}/v/${token}`, expires_at: expires?.toISOString() || null })
}
