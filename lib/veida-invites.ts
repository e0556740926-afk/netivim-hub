// "ועידת נתיבים" invitee board — shared by the link-only page and its API.
// Client-safe: no server imports.

export const INVITE_OWNERS = ['עידן גרסון', 'אלעזר מיארה', 'חיים שפר', 'נריה שבזי', 'אהוד סנדרוסי', 'אלכס שירצקי', 'דודי פלאי'] as const

export const INVITE_STATUSES = [
  { key: 'invited', label: 'נשלחה הזמנה ראשונית' },
  { key: 'registered', label: 'נרשם' },
  { key: 'confirmed', label: 'אישר הגעה' },
  { key: 'reminded', label: 'תוזכר' },
  { key: 'declined', label: 'התבקש להירשם ולא יגיע' },
] as const
export type InviteStatus = (typeof INVITE_STATUSES)[number]['key']
export const STATUS_LABEL: Record<string, string> = Object.fromEntries(INVITE_STATUSES.map(s => [s.key, s.label]))
export function isStatus(v: unknown): v is InviteStatus { return typeof v === 'string' && v in STATUS_LABEL }
export function isOwner(v: unknown): boolean { return typeof v === 'string' && (INVITE_OWNERS as readonly string[]).includes(v) }

export type Invitee = {
  id: number; name: string; role: string; phone: string; owner: string; status: InviteStatus | null; notes: string
  registered: boolean; registeredAt: string | null; source: string; createdAt: string
}

/** A registration on the event page outranks "invited"/"reminded"/no status; a manual choice of anything else stands. */
export function effectiveStatus(stored: InviteStatus | null, registered: boolean): InviteStatus | null {
  if (registered && (stored === null || stored === 'invited' || stored === 'reminded')) return 'registered'
  return stored
}

/** Digits only, 972… → 0…, a 9-digit 5… → 05…. Returns '' when it isn't an Israeli mobile. */
export function cleanMobile(v: unknown): string {
  let d = String(v ?? '').replace(/\D/g, '')
  if (d.startsWith('972')) d = '0' + d.slice(3)
  if (/^5\d{8}$/.test(d)) d = '0' + d
  return /^05\d{8}$/.test(d) ? d : ''
}

/** Hebrew letters and single spaces only, without a leading "הרב". Used to match a name across tables. */
export function nameKey(v: unknown): string {
  return String(v ?? '').replace(/[^א-ת ]/g, '').replace(/\s+/g, ' ').trim().replace(/^הרב /, '')
}

/**
 * Phone suggestions for invitees with no phone, from people whose name matches exactly
 * (contacts, registrants). Only a name that points to one single phone is used.
 */
export function matchPhones(invitees: { id: number; name: string; phone: string }[], people: { name: string; phone: string }[]) {
  const byName = new Map<string, Set<string>>()
  for (const p of people) {
    const k = nameKey(p.name), ph = cleanMobile(p.phone)
    if (!k || !ph) continue
    if (!byName.has(k)) byName.set(k, new Set())
    byName.get(k)!.add(ph)
  }
  const out: { id: number; phone: string }[] = []
  for (const i of invitees) {
    if (i.phone) continue
    const set = byName.get(nameKey(i.name))
    if (set && set.size === 1) out.push({ id: i.id, phone: [...set][0] })
  }
  return out
}

/** Contact owner / coordinator name → one of the board's owners ("ראובן נריה שבזי" → "נריה שבזי"), or ''. */
export function mapOwner(...raw: unknown[]): string {
  for (const r of raw) {
    const k = nameKey(r)
    if (!k) continue
    const hit = INVITE_OWNERS.find(o => k === o || ` ${k} `.includes(` ${o} `))
    if (hit) return hit
  }
  return ''
}

type SyncInvitee = { id: number; name: string; phone: string; contactId: number | null }
type SyncContact = { id: number; name: string; role: string; phone: string; owner: string }
/**
 * Contacts → invitee list. A contact already on the list (same phone, or same name when the invitee has
 * no phone / the same phone) is linked to that row (filling its phone if empty); any other contact is added.
 * A contact that was ever linked — even to a row removed from the board — is never added again.
 */
export function planContactSync(invitees: SyncInvitee[], contacts: SyncContact[]) {
  const linked = new Set(invitees.filter(i => i.contactId).map(i => Number(i.contactId)))
  const free = invitees.filter(i => !i.contactId)
  const links: { id: number; contactId: number; phone: string }[] = [], inserts: { contactId: number; name: string; role: string; phone: string; owner: string }[] = []
  const taken = new Set<number>()
  for (const c of contacts) {
    if (linked.has(c.id)) continue
    const name = String(c.name ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
    if (nameKey(name).length < 2) continue
    const phone = cleanMobile(c.phone), key = nameKey(name)
    let match = phone ? free.find(i => !taken.has(i.id) && i.phone === phone) : undefined
    if (!match) {
      const byName = free.filter(i => !taken.has(i.id) && nameKey(i.name) === key && (!i.phone || !phone || i.phone === phone))
      if (byName.length === 1) match = byName[0]
    }
    if (match) { taken.add(match.id); links.push({ id: match.id, contactId: c.id, phone: match.phone ? '' : phone }) }
    else inserts.push({ contactId: c.id, name, role: String(c.role ?? '').replace(/\s+/g, ' ').trim().slice(0, 200), phone, owner: c.owner })
  }
  return { links, inserts }
}

export class BoardError extends Error { constructor(message: string, public status = 400) { super(message) } }

const clip = (v: unknown, n: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n)

/** New invitee: every field is required. */
export function parseNewInvitee(b: any) {
  const name = clip(b?.name, 120), role = clip(b?.role, 200), phone = cleanMobile(b?.phone), owner = clip(b?.owner, 60), status = b?.status
  if (name.length < 2) throw new BoardError('נא למלא שם')
  if (!role) throw new BoardError('נא למלא תפקיד')
  if (!phone) throw new BoardError('נא למלא מספר נייד תקין')
  if (!isOwner(owner)) throw new BoardError('נא לבחור אחראי')
  if (!isStatus(status)) throw new BoardError('נא לבחור סטטוס')
  return { name, role, phone, owner, status: status as InviteStatus, notes: clip(b?.notes, 500) }
}

/** Partial edit from the board. Required fields can be changed but not emptied. */
export function parseInviteePatch(b: any) {
  const out: Partial<{ name: string; role: string; phone: string; owner: string; status: InviteStatus; notes: string }> = {}
  if ('name' in (b ?? {})) { const v = clip(b.name, 120); if (v.length < 2) throw new BoardError('נא למלא שם'); out.name = v }
  if ('role' in (b ?? {})) { const v = clip(b.role, 200); if (!v) throw new BoardError('נא למלא תפקיד'); out.role = v }
  if ('phone' in (b ?? {})) { const v = cleanMobile(b.phone); if (!v) throw new BoardError('מספר נייד לא תקין'); out.phone = v }
  if ('owner' in (b ?? {})) { if (!isOwner(b.owner)) throw new BoardError('אחראי לא תקין'); out.owner = b.owner }
  if ('status' in (b ?? {})) { if (!isStatus(b.status)) throw new BoardError('סטטוס לא תקין'); out.status = b.status }
  if ('notes' in (b ?? {})) out.notes = clip(b.notes, 500)
  if (!Object.keys(out).length) throw new BoardError('אין מה לעדכן')
  return out
}

export function validBoardToken(t: unknown): t is string { return typeof t === 'string' && /^[a-f0-9]{20,64}$/.test(t) }
