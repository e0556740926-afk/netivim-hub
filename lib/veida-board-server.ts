// Server side of the link-only invitee board (/v/[token]). The secret token in the URL is the only key.
import { NextResponse } from 'next/server'
import sql from '@/lib/db'
import { hasColumn } from '@/lib/schema'
import { BoardError, cleanMobile, effectiveStatus, mapOwner, matchPhones, planContactSync, validBoardToken, type Invitee, type InviteStatus } from '@/lib/veida-invites'

export async function boardEvent(token: unknown) {
  if (!validBoardToken(token)) throw new BoardError('הקישור אינו תקין', 404)
  const [row] = await sql`SELECT e.id, e.name, e.date, e.time FROM veida_boards b JOIN events e ON e.id = b.event_id WHERE b.token = ${token} LIMIT 1`
  if (!row) throw new BoardError('הקישור אינו תקין', 404)
  return row as { id: number; name: string; date: unknown; time: string | null }
}

/** Live registrations of the event (main registrant rows, not cancelled), keyed by normalized phone. */
async function registrations(eventId: number) {
  const rows = await sql`SELECT name, phone, created_at FROM event_attendees WHERE event_id = ${eventId} AND companion_of IS NULL AND declined_at IS NULL`
  const byPhone = new Map<string, { name: string; at: string }>()
  for (const r of rows as any[]) { const p = cleanMobile(r.phone); if (p && !byPhone.has(p)) byPhone.set(p, { name: r.name, at: new Date(r.created_at).toISOString() }) }
  return byPhone
}

export async function listBoard(eventId: number) {
  const [rows, regs] = await Promise.all([
    sql`SELECT id, name, role, phone, owner, status, notes, source, created_at FROM veida_invitees WHERE event_id = ${eventId} AND deleted_at IS NULL ORDER BY id`,
    registrations(eventId),
  ])
  const invited = new Set<string>()
  const invitees: Invitee[] = (rows as any[]).map(r => {
    const reg = r.phone ? regs.get(r.phone) : undefined
    if (r.phone) invited.add(r.phone)
    return {
      id: Number(r.id), name: r.name, role: r.role, phone: r.phone, owner: r.owner, notes: r.notes, source: r.source,
      status: effectiveStatus((r.status as InviteStatus) || null, !!reg), registered: !!reg, registeredAt: reg?.at ?? null,
      createdAt: new Date(r.created_at).toISOString(),
    }
  })
  // People who registered on the event page but are not on the invitee list.
  const outside = [...regs.entries()].filter(([p]) => !invited.has(p)).map(([phone, r]) => ({ name: r.name, phone, at: r.at }))
  return { invitees, outside }
}

/**
 * Every contact in "אנשי קשר ושותפים" appears on the list under its owner. Runs on each load; best-effort —
 * a failure here never blocks the board. Contacts removed from the board stay removed (linked by contact_id).
 */
export async function syncContacts(eventId: number) {
  try {
    if (!await hasColumn('veida_invitees', 'contact_id')) return 0
    const [inv, contacts] = await Promise.all([
      sql`SELECT id, name, phone, contact_id FROM veida_invitees WHERE event_id = ${eventId}`,
      sql`SELECT c.id, c.name, COALESCE(c.role, '') AS role, COALESCE(c.org, '') AS org, COALESCE(c.phone, '') AS phone, c.owner, co.name AS coord
        FROM contacts c LEFT JOIN coordinators co ON co.id = c.coordinator_id WHERE c.deleted_at IS NULL ORDER BY c.id`,
    ])
    const plan = planContactSync(
      (inv as any[]).map(i => ({ id: Number(i.id), name: i.name, phone: i.phone, contactId: i.contact_id == null ? null : Number(i.contact_id) })),
      (contacts as any[]).map(c => ({ id: Number(c.id), name: c.name, role: [c.role, c.org].map((x: string) => x.trim()).filter(Boolean).join(' · '), phone: c.phone, owner: mapOwner(c.owner, c.coord) })),
    )
    for (const l of plan.links) await sql`UPDATE veida_invitees SET contact_id = ${l.contactId}, phone = CASE WHEN phone = '' THEN ${l.phone} ELSE phone END, updated_at = now() WHERE id = ${l.id} AND contact_id IS NULL`.catch(() => null)
    for (const c of plan.inserts) await sql`INSERT INTO veida_invitees (event_id, name, role, phone, owner, status, source, contact_id)
      VALUES (${eventId}, ${c.name}, ${c.role}, ${c.phone}, ${c.owner}, NULL, 'contacts', ${c.contactId})
      ON CONFLICT (event_id, contact_id) WHERE contact_id IS NOT NULL DO NOTHING`
    return plan.links.length + plan.inserts.length
  } catch (e) { console.error('[veida-board] contact sync', e); return 0 }
}

/** Fill empty phones from contacts and from the event's registrants, only where the name points to a single phone. */
export async function fillPhones(eventId: number) {
  const [inv, contacts, regs] = await Promise.all([
    sql`SELECT id, name, phone FROM veida_invitees WHERE event_id = ${eventId} AND deleted_at IS NULL AND phone = ''`,
    sql`SELECT name, phone FROM contacts WHERE deleted_at IS NULL AND COALESCE(phone, '') <> ''`,
    sql`SELECT name, phone FROM event_attendees WHERE event_id = ${eventId} AND companion_of IS NULL`,
  ])
  const matches = matchPhones(inv as any[], [...(contacts as any[]), ...(regs as any[])])
  for (const m of matches) await sql`UPDATE veida_invitees SET phone = ${m.phone}, updated_at = now() WHERE id = ${m.id} AND phone = ''`
  return matches.length
}

export function boardFailure(e: unknown) {
  if (e instanceof BoardError) return NextResponse.json({ error: e.message }, { status: e.status })
  console.error('[veida-board]', e)
  return NextResponse.json({ error: 'משהו השתבש. נסו שוב בעוד רגע.' }, { status: 500 })
}

export const noStore = { headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } }
