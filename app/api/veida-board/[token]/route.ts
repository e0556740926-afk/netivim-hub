// Link-only invitee board for "ועידת נתיבים". Public in middleware; the token is checked here on every call.
import { NextRequest, NextResponse } from 'next/server'
import sql from '@/lib/db'
import { boardEvent, boardFailure, fillPhones, linkRegistrant, listBoard, noStore, registerInvitee, syncContacts } from '@/lib/veida-board-server'
import { BoardError, parseInviteePatch, parseNewInvitee } from '@/lib/veida-invites'

type Ctx = { params: Promise<{ token: string }> }

export async function GET(req: NextRequest, ctx: Ctx) {
  try {
    const ev = await boardEvent((await ctx.params).token, req)
    await syncContacts(Number(ev.id))
    const data = await listBoard(Number(ev.id))
    return NextResponse.json({ event: { name: ev.name, date: ev.date, time: ev.time }, ...data }, noStore)
  } catch (e) { return boardFailure(e) }
}

/** Add an invitee (all fields required), or {action:'fill-phones'} / {action:'link'|'unlink', id, attendeeId}. */
export async function POST(req: NextRequest, ctx: Ctx) {
  try {
    const ev = await boardEvent((await ctx.params).token, req), eventId = Number(ev.id)
    const body = await req.json().catch(() => null)
    if (body?.action === 'fill-phones') return NextResponse.json({ ok: true, filled: await fillPhones(eventId) }, noStore)
    if (body?.action === 'link' || body?.action === 'unlink') {
      const id = Number(body.id), attendeeId = Number(body.attendeeId)
      if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(attendeeId) || attendeeId <= 0) throw new BoardError('בקשה לא תקינה')
      await linkRegistrant(eventId, id, attendeeId, body.action === 'unlink')
      return NextResponse.json({ ok: true }, noStore)
    }
    const v = parseNewInvitee(body)
    const [dup] = await sql`SELECT name FROM veida_invitees WHERE event_id = ${eventId} AND deleted_at IS NULL AND phone = ${v.phone} LIMIT 1`
    if (dup) throw new BoardError(`המספר כבר ברשימה (${dup.name})`, 409)
    const [row] = await sql`INSERT INTO veida_invitees (event_id, name, role, phone, owner, status, notes, source)
      VALUES (${eventId}, ${v.name}, ${v.role}, ${v.phone}, ${v.owner}, ${v.status}, ${v.notes}, 'board') RETURNING id`
    const registration = v.status === 'registered' ? await registerInvitee(eventId, Number(row.id)) : null
    return NextResponse.json({ ok: true, id: Number(row.id), registration }, noStore)
  } catch (e) { return boardFailure(e) }
}

/** Edit one invitee: {id, ...fields}. */
export async function PATCH(req: NextRequest, ctx: Ctx) {
  try {
    const ev = await boardEvent((await ctx.params).token, req), eventId = Number(ev.id)
    const body = await req.json().catch(() => null), id = Number(body?.id)
    if (!Number.isInteger(id) || id <= 0) throw new BoardError('מוזמן לא נמצא', 404)
    const { id: _ignored, ...fields } = body
    const p = parseInviteePatch(fields)
    if (p.phone) {
      const [dup] = await sql`SELECT name FROM veida_invitees WHERE event_id = ${eventId} AND deleted_at IS NULL AND phone = ${p.phone} AND id <> ${id} LIMIT 1`
      if (dup) throw new BoardError(`המספר כבר ברשימה (${dup.name})`, 409)
    }
    const [prev] = await sql`SELECT status FROM veida_invitees WHERE id = ${id} AND event_id = ${eventId} AND deleted_at IS NULL`
    const [row] = await sql`UPDATE veida_invitees SET
        name = COALESCE(${p.name ?? null}, name), role = COALESCE(${p.role ?? null}, role), phone = COALESCE(${p.phone ?? null}, phone),
        owner = COALESCE(${p.owner ?? null}, owner), status = COALESCE(${p.status ?? null}, status), notes = COALESCE(${p.notes ?? null}, notes),
        updated_at = now()
      WHERE id = ${id} AND event_id = ${eventId} AND deleted_at IS NULL RETURNING id`
    if (!row) throw new BoardError('מוזמן לא נמצא', 404)
    // Status moved to "נרשם" — or a phone was added to someone already marked "נרשם": register them for real
    // (confirmation + admins' note). Idempotent: someone already registered is only linked.
    const nowRegistered = p.status === 'registered' && prev?.status !== 'registered'
    const phoneForRegistered = !!p.phone && p.status === undefined && prev?.status === 'registered'
    const registration = nowRegistered || phoneForRegistered ? await registerInvitee(eventId, id) : null
    return NextResponse.json({ ok: true, registration }, noStore)
  } catch (e) { return boardFailure(e) }
}

/** Remove (soft) one invitee: ?id=… ; {restore:true} in the body brings it back. */
export async function DELETE(req: NextRequest, ctx: Ctx) {
  try {
    const ev = await boardEvent((await ctx.params).token, req), eventId = Number(ev.id)
    const id = Number(req.nextUrl.searchParams.get('id')), restore = req.nextUrl.searchParams.get('restore') === '1'
    if (!Number.isInteger(id) || id <= 0) throw new BoardError('מוזמן לא נמצא', 404)
    const [row] = restore
      ? await sql`UPDATE veida_invitees SET deleted_at = NULL, updated_at = now() WHERE id = ${id} AND event_id = ${eventId} RETURNING id`
      : await sql`UPDATE veida_invitees SET deleted_at = now(), updated_at = now() WHERE id = ${id} AND event_id = ${eventId} AND deleted_at IS NULL RETURNING id`
    if (!row) throw new BoardError('מוזמן לא נמצא', 404)
    return NextResponse.json({ ok: true }, noStore)
  } catch (e) { return boardFailure(e) }
}
