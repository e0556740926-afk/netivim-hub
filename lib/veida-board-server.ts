// Server side of the link-only invitee board (/v/[token]). The secret token in the URL
// plus a short access code (set at /admin/privacy) open it; the link expires after the event.
import { NextResponse, type NextRequest } from 'next/server'
import { createHash, createHmac, timingSafeEqual } from 'crypto'
import sql from '@/lib/db'
import { hasColumn } from '@/lib/schema'
import { notifyManagersOfRegistration, sendRegistrationConfirmation } from '@/lib/event-notify'
import { regNo } from '@/lib/veida'
import { BOARD_CODE_REQUIRED, BoardError, INVITE_OWNERS, cleanMobile, nameMatch, effectiveStatus, mapOwner, matchPhones, matchRegistrants, planContactSync, validBoardToken, type Invitee, type InviteStatus } from '@/lib/veida-invites'

export const codeHash = (token: string, code: string) => createHash('sha256').update(`${token}:${code.trim()}`).digest('hex')
const cookieName = (token: string) => `vb_${token.slice(0, 12)}`
const pass = (token: string, hash: string) => createHmac('sha256', process.env.NEXTAUTH_SECRET || 'netivim').update(`${token}:${hash}`).digest('hex')

/**
 * The board behind a token, after checking expiry and the access code
 * (an HttpOnly cookie set by /unlock). A board with no code set yet stays
 * open as before, so nothing breaks until a manager sets one.
 */
export async function boardEvent(token: unknown, req?: NextRequest) {
  if (!validBoardToken(token)) throw new BoardError('הקישור אינו תקין', 404)
  const secured = await hasColumn('veida_boards', 'access_code_hash')
  const [row] = secured
    ? await sql`SELECT e.id, e.name, e.date, e.time, b.access_code_hash, b.expires_at FROM veida_boards b JOIN events e ON e.id = b.event_id WHERE b.token = ${token} LIMIT 1`
    : await sql`SELECT e.id, e.name, e.date, e.time FROM veida_boards b JOIN events e ON e.id = b.event_id WHERE b.token = ${token} LIMIT 1`
  if (!row) throw new BoardError('הקישור אינו תקין', 404)
  if (row.expires_at && new Date(row.expires_at).getTime() < Date.now()) throw new BoardError('תוקף הקישור הסתיים', 410)
  if (row.access_code_hash) {
    const given = req?.cookies.get(cookieName(token))?.value || ''
    const want = pass(token, row.access_code_hash)
    if (given.length !== want.length || !timingSafeEqual(Buffer.from(given), Buffer.from(want))) throw new BoardError(BOARD_CODE_REQUIRED, 401)
  }
  return row as { id: number; name: string; date: unknown; time: string | null }
}

/** Checks the code (10 wrong tries → 30 minutes locked) and returns the cookie response. */
export async function unlockBoard(token: unknown, code: unknown) {
  if (!validBoardToken(token)) throw new BoardError('הקישור אינו תקין', 404)
  const [b] = await sql`SELECT access_code_hash, expires_at, code_failures, code_fail_at FROM veida_boards WHERE token = ${token} LIMIT 1`
  if (!b) throw new BoardError('הקישור אינו תקין', 404)
  if (!b.access_code_hash) return NextResponse.json({ ok: true }, noStore)
  if (b.expires_at && new Date(b.expires_at).getTime() < Date.now()) throw new BoardError('תוקף הקישור הסתיים', 410)
  const recent = b.code_fail_at && Date.now() - new Date(b.code_fail_at).getTime() < 30 * 60_000
  if (recent && Number(b.code_failures) >= 10) throw new BoardError('יותר מדי ניסיונות. נסו שוב בעוד חצי שעה.', 429)
  const c = String(code ?? '').replace(/\D/g, '').slice(0, 12)
  if (!c || codeHash(token, c) !== b.access_code_hash) {
    await sql`UPDATE veida_boards SET code_failures = CASE WHEN code_fail_at > now() - interval '30 minutes' THEN code_failures + 1 ELSE 1 END, code_fail_at = now() WHERE token = ${token}`
    await new Promise(r => setTimeout(r, 600))
    throw new BoardError('הקוד שגוי', 403)
  }
  await sql`UPDATE veida_boards SET code_failures = 0 WHERE token = ${token}`
  const res = NextResponse.json({ ok: true }, noStore)
  const until = b.expires_at ? new Date(b.expires_at) : new Date(Date.now() + 30 * 86400_000)
  res.cookies.set(cookieName(token), pass(token, b.access_code_hash), { httpOnly: true, secure: true, sameSite: 'strict', path: `/api/veida-board/${token}`, expires: until })
  return res
}

/** Live registrations of the event: main registrants only (companions are not invitees), not cancelled. */
async function registrations(eventId: number) {
  const rows = await sql`SELECT id, name, phone, created_at, COALESCE(registration_answers->>'role_org', '') AS role
    FROM event_attendees WHERE event_id = ${eventId} AND companion_of IS NULL AND declined_at IS NULL ORDER BY id`
  return (rows as any[]).map(r => ({ id: Number(r.id), name: String(r.name || ''), phone: cleanMobile(r.phone), role: String(r.role || ''), at: new Date(r.created_at).toISOString() }))
}

export async function listBoard(eventId: number) {
  const linkCols = await hasColumn('veida_invitees', 'attendee_id')
  const [rows, regs] = await Promise.all([
    linkCols
      ? sql`SELECT id, name, role, phone, owner, status, notes, source, created_at, attendee_id, rejected_attendees FROM veida_invitees WHERE event_id = ${eventId} AND deleted_at IS NULL ORDER BY id`
      : sql`SELECT id, name, role, phone, owner, status, notes, source, created_at FROM veida_invitees WHERE event_id = ${eventId} AND deleted_at IS NULL ORDER BY id`,
    registrations(eventId),
  ])
  const list = (rows as any[]).map(r => ({ ...r, id: Number(r.id), attendeeId: r.attendee_id == null ? null : Number(r.attendee_id), rejected: (r.rejected_attendees || []).map(Number) }))
  const m = matchRegistrants(list, regs)
  // Persist new automatic links (and fill an empty phone from the registration) — best-effort.
  if (linkCols) for (const l of m.newLinks) {
    const reg = regs.find(r => r.id === l.attendeeId)
    try { await sql`UPDATE veida_invitees SET attendee_id = ${l.attendeeId}, phone = CASE WHEN phone = '' THEN ${reg?.phone || ''} ELSE phone END, updated_at = now() WHERE id = ${l.inviteeId} AND attendee_id IS NULL` } catch { /* shown as linked anyway */ }
  }
  const regById = new Map(regs.map(r => [r.id, r]))
  const invitees: Invitee[] = list.map(r => {
    const hit = m.byInvitee.get(r.id), reg = hit ? regById.get(hit.regId) : undefined
    const filled = !r.phone && reg && m.newLinks.some(l => l.inviteeId === r.id) ? reg.phone : r.phone
    return {
      id: r.id, name: r.name, role: r.role, phone: filled, owner: r.owner, notes: r.notes, source: r.source,
      status: effectiveStatus((r.status as InviteStatus) || null, !!reg), registered: !!reg, registeredAt: reg?.at ?? null,
      registeredAs: reg && reg.name.trim() !== String(r.name).trim() ? reg.name : null, registeredId: reg?.id ?? null, linkedBy: hit ? hit.by : null,
      createdAt: new Date(r.created_at).toISOString(),
    }
  })
  // Registered on the event page but not matched to anyone on the list. Staff (the board's owners) are left out.
  const byId = new Map(invitees.map(i => [i.id, i]))
  const isStaff = (n: string) => !!mapOwner(n) || INVITE_OWNERS.some(o => nameMatch(o, n) === 2)
  const outside = regs.filter(r => !m.used.has(r.id) && !isStaff(r.name)).map(r => ({
    attendeeId: r.id, name: r.name, phone: r.phone, role: r.role, at: r.at,
    suggestions: (m.suggestions.get(r.id) || []).slice(0, 3).map(id => byId.get(id)).filter(Boolean).map(i => ({ id: i!.id, name: i!.name, role: i!.role, owner: i!.owner })),
  }))
  // Reconciliation with the event's registrants page: everyone there = on the list + staff + not identified (+ companions).
  const [cnt] = await sql`SELECT count(*) FILTER (WHERE companion_of IS NOT NULL)::int AS companions, count(*)::int AS total FROM event_attendees WHERE event_id = ${eventId} AND declined_at IS NULL`
  const summary = {
    total: Number(cnt?.total || 0), companions: Number(cnt?.companions || 0), registrants: regs.length,
    onList: m.used.size, staff: regs.filter(r => !m.used.has(r.id) && isStaff(r.name)).length, unidentified: outside.length,
    manualOnly: invitees.filter(i => i.status === 'registered' && !i.registered).length,
  }
  return { invitees, outside, summary }
}

/** A person confirms (or rejects) that a registrant is a given invitee. */
export async function linkRegistrant(eventId: number, inviteeId: number, attendeeId: number, reject = false) {
  if (!await hasColumn('veida_invitees', 'attendee_id')) throw new BoardError('הקישור עדיין לא זמין, נסו שוב בעוד דקה', 503)
  const [reg] = await sql`SELECT id, phone FROM event_attendees WHERE id = ${attendeeId} AND event_id = ${eventId} AND companion_of IS NULL LIMIT 1`
  if (!reg) throw new BoardError('הנרשם לא נמצא', 404)
  const [row] = reject
    ? await sql`UPDATE veida_invitees SET rejected_attendees = array_append(array_remove(rejected_attendees, ${attendeeId}::bigint), ${attendeeId}::bigint),
        attendee_id = CASE WHEN attendee_id = ${attendeeId} THEN NULL ELSE attendee_id END, updated_at = now()
        WHERE id = ${inviteeId} AND event_id = ${eventId} AND deleted_at IS NULL RETURNING id`
    : await sql`UPDATE veida_invitees SET attendee_id = ${attendeeId}, rejected_attendees = array_remove(rejected_attendees, ${attendeeId}::bigint),
        phone = CASE WHEN phone = '' THEN ${cleanMobile(reg.phone)} ELSE phone END, updated_at = now()
        WHERE id = ${inviteeId} AND event_id = ${eventId} AND deleted_at IS NULL RETURNING id`
  if (!row) throw new BoardError('מוזמן לא נמצא', 404)
  if (!reject) await sql`UPDATE veida_invitees SET attendee_id = NULL WHERE event_id = ${eventId} AND attendee_id = ${attendeeId} AND id <> ${inviteeId}`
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

export type BoardRegistration = { result: 'registered' | 'already' | 'no-phone' | 'failed'; regNo?: string }

/**
 * The status was set to "נרשם" on the board: registers the person to the event for real
 * (as if they filled the form) — WhatsApp confirmation to them, a note to the admins,
 * the row linked to the registration. Someone already registered is only linked.
 * Best-effort: never throws, the status itself is saved either way.
 */
export async function registerInvitee(eventId: number, inviteeId: number): Promise<BoardRegistration> {
  try {
    const [inv] = await sql`SELECT id, name, role, phone, owner FROM veida_invitees WHERE id = ${inviteeId} AND event_id = ${eventId} AND deleted_at IS NULL`
    if (!inv) return { result: 'failed' }
    const phone = cleanMobile(inv.phone)
    if (!phone) return { result: 'no-phone' }
    const tail = phone.slice(-9)
    const linkCols = await hasColumn('veida_invitees', 'attendee_id')
    const link = async (attendeeId: number) => { if (linkCols) await sql`UPDATE veida_invitees SET attendee_id = ${attendeeId}, updated_at = now() WHERE id = ${inviteeId}`.catch(() => null) }
    const [att] = await sql`SELECT id FROM event_attendees WHERE event_id = ${eventId} AND companion_of IS NULL AND declined_at IS NULL
      AND right(regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g'), 9) = ${tail} ORDER BY id LIMIT 1`
    if (att) { await link(Number(att.id)); return { result: 'already', regNo: regNo(att.id) } }

    const [ev] = await sql`SELECT id, name, date, time, location, page_design FROM events WHERE id = ${eventId}`
    if (!ev) return { result: 'failed' }
    const name = String(inv.name || '').trim()
    const [res] = await sql`SELECT * FROM register_event_attendee(${eventId}, ${name}, ${phone}, '', 'manual', null::uuid, null::jsonb, null::jsonb, 0, false)`
    const attendeeId = Number(res.attendee_id)
    await link(attendeeId)
    if (res.already_registered) return { result: 'already', regNo: regNo(attendeeId) }
    const role = String(inv.role || '').trim()
    if (role) await sql`UPDATE event_attendees SET registration_answers = COALESCE(registration_answers, '{}'::jsonb) || ${JSON.stringify({ role_org: role, via: 'board' })}::jsonb WHERE id = ${attendeeId}`.catch(() => null)
    await sendRegistrationConfirmation({ event: ev as any, attendeeId, name, phone, guest: null, waitlisted: !!res.is_waitlisted, template: 'board-confirmation' })
    const owner = String(inv.owner || '').trim()
    const note = [role, 'סומן "נרשם" בלוח המוזמנים', owner ? `הזמין: ${owner}` : ''].filter(Boolean).join(' · ')
    await notifyManagersOfRegistration({ event: ev as any, attendeeId, answers: { name: `${name} (${note})` }, guest: null })
    return { result: 'registered', regNo: regNo(attendeeId) }
  } catch (e) {
    console.error('[veida-board] register', e instanceof Error ? e.message : e)
    return { result: 'failed' }
  }
}

export function boardFailure(e: unknown) {
  if (e instanceof BoardError) return NextResponse.json({ error: e.message }, { status: e.status })
  console.error('[veida-board]', e)
  return NextResponse.json({ error: 'משהו השתבש. נסו שוב בעוד רגע.' }, { status: 500 })
}

export const noStore = { headers: { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } }
