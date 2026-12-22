// "ועידת נתיבים" invitee board — shared by the link-only page and its API.
// Client-safe: no server imports.

export const INVITE_OWNERS = ['עידן גרסון', 'אלעזר מיארה', 'חיים שפר', 'נריה שבזי', 'אהוד סנדרוסי', 'אלכס שירצקי', 'דודי פלאי'] as const

export const INVITE_STATUSES = [
  { key: 'invited', label: 'נשלחה הזמנה ראשונית' },
  { key: 'bot_sent', label: 'קיבל הודעה מהבוט' },
  { key: 'no_answer_1', label: 'לא ענה 1' },
  { key: 'no_answer_2', label: 'לא ענה 2' },
  { key: 'call_back', label: 'לחזור אליו' },
  { key: 'asked', label: 'התבקש להירשם ואמר שיירשם' },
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
  registered: boolean; registeredAt: string | null; registeredAs: string | null; registeredId: number | null; linkedBy: 'phone' | 'name' | null; source: string; createdAt: string
}

/** A registration on the event page outranks "invited"/"bot_sent"/"asked"/"reminded"/no status; a manual choice of anything else stands. */
export function effectiveStatus(stored: InviteStatus | null, registered: boolean): InviteStatus | null {
  if (registered && (stored === null || stored === 'invited' || stored === 'bot_sent' || stored === 'no_answer_1' || stored === 'no_answer_2' || stored === 'call_back' || stored === 'asked' || stored === 'reminded')) return 'registered'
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

// ── Registrants ↔ invitees: the registration name is often not the name on the list
// ("אלי דן" registers as "אליהו דן", "חורוזובסקי" as "חורזבסקי").

/** Short / long forms of the same first name. Both directions are checked. */
const NICK: Record<string, string[]> = {
  'אלי': ['אליהו', 'אליעזר', 'אליאור', 'אליקים', 'אלימלך'], 'יוסי': ['יוסף'], 'איציק': ['יצחק'], 'מוטי': ['מרדכי'], 'שימי': ['שמעון'],
  'מוישי': ['משה'], 'מושי': ['משה'], 'דובי': ['דב', 'דוב'], 'בני': ['בנימין', 'בניהו'], 'אבי': ['אברהם', 'אביחי', 'אביעד', 'אבישי'], 'רפי': ['רפאל'],
  'בנצי': ['בן ציון', 'בנציון'], 'צדוקי': ['צדוק'], 'שלומי': ['שלמה'], 'קובי': ['יעקב'], 'יענקי': ['יעקב'], 'חיימי': ['חיים'], 'שמוליק': ['שמואל'],
  'דודי': ['דוד'], 'רמי': ['רחמים', 'אברהם'], 'זאבי': ['זאב'], 'נחום': ['תנחום'], 'אהרון': ['אהרן'], 'סיוון': ['סיון'], 'נועם': ['נעם'],
  'יהונתן': ['יונתן'], 'עמנואל': ['עימנואל'], 'אפי': ['אפרים'], 'גבי': ['גבריאל'], 'צבי': ['הירש'], 'ישראל': ['שרולי', 'שרוליק'],
}
function sameFirst(a: string, b: string) {
  if (a === b) return true
  if (NICK[a]?.includes(b) || NICK[b]?.includes(a)) return true
  return false
}
export function editDistance(a: string, b: string) {
  const m = a.length, n = b.length
  if (Math.abs(m - n) > 3) return 9
  let prev = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= m; i++) {
    const cur = [i]
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[n]
}
/** Spelling variants: drop vav/yod (matres lectionis) and geresh so "חורוזובסקי"≈"חורזבסקי", "זיגדון"≈"זגדון". */
const skeleton = (w: string) => w.replace(/[וי]/g, '')
function sameSurname(a: string, b: string) {
  if (a === b || skeleton(a) === skeleton(b)) return true
  return a.length >= 5 && b.length >= 5 && editDistance(a, b) <= 1
}
function splitName(v: string) { const w = nameKey(v).split(' ').filter(Boolean); return { first: w[0] || '', last: w.length > 1 ? w[w.length - 1] : '', words: w } }

/** 2 = same person for sure (auto-link), 1 = likely, show as a suggestion, 0 = no. */
export function nameMatch(invitee: string, registrant: string): 0 | 1 | 2 {
  const a = splitName(invitee), b = splitName(registrant)
  if (!a.first || !b.first) return 0
  if (a.words.join(' ') === b.words.join(' ')) return 2
  if (a.last && b.last) {
    const sur = sameSurname(a.last, b.last), first = sameFirst(a.first, b.first) || skeleton(a.first) === skeleton(b.first)
    if (sur && first) return 2
    if (sur && a.last.length >= 3) return 1 // same family name, different first name — e.g. two people from one family
    if (first && editDistance(a.last, b.last) <= 2) return 1
  }
  // One side is a first name only ("אפרים", "נתן"): never auto.
  if (!a.last || !b.last) return sameFirst(a.first, b.first) ? 1 : 0
  return 0
}

const COMMON = new Set(['רכז', 'רכזת', 'מנהל', 'מנהלת', 'נוער', 'קידום', 'ישיבת', 'עמותת', 'בעמותה', 'תוכנית', 'תכנית', 'ראש', 'סגן', 'חרדים', 'חרדי', 'מחלקת', 'תחום', 'בעיר', 'עיריית'])
/** Same first name and a distinctive word shared between the invitee's name/role and the registrant's role ("עומר זרקור" ↔ "…תכנית זרקור"). */
export function roleHint(inv: { name: string; role: string }, reg: { name: string; role: string }) {
  const a = splitName(inv.name), b = splitName(reg.name)
  if (!a.first || !sameFirst(a.first, b.first)) return false
  const words = (v: string) => new Set(nameKey(v).split(' ').filter(w => w.length >= 3 && !COMMON.has(w)))
  const theirs = words(reg.role)
  return [...words(`${inv.name} ${inv.role}`)].some(w => w !== a.first && theirs.has(w))
}

type MInv = { id: number; name: string; role: string; phone: string; attendeeId: number | null; rejected: number[] }
type MReg = { id: number; name: string; phone: string; role: string }
/**
 * Which registrant is which invitee. Phone match first, then a confirmed link (attendee_id), then names:
 * a name match of 2 that points to one free invitee (and that invitee to only this registrant) is linked automatically;
 * weaker or ambiguous candidates come back as suggestions for a person to confirm.
 */
export function matchRegistrants(invitees: MInv[], regs: MReg[]) {
  const byInvitee = new Map<number, { regId: number; by: 'phone' | 'name' }>()
  const used = new Set<number>()
  const regById = new Map(regs.map(r => [r.id, r]))
  for (const i of invitees) {
    if (!i.phone) continue
    const r = regs.find(r => !used.has(r.id) && cleanMobile(r.phone) === i.phone)
    if (r) { byInvitee.set(i.id, { regId: r.id, by: 'phone' }); used.add(r.id) }
  }
  for (const i of invitees) {
    if (byInvitee.has(i.id) || !i.attendeeId || !regById.has(i.attendeeId) || used.has(i.attendeeId)) continue
    byInvitee.set(i.id, { regId: i.attendeeId, by: 'name' }); used.add(i.attendeeId)
  }
  const free = () => invitees.filter(i => !byInvitee.has(i.id))
  const newLinks: { inviteeId: number; attendeeId: number }[] = []
  const suggestions = new Map<number, number[]>()
  const pending = regs.filter(r => !used.has(r.id))
  const strong = new Map<number, number[]>()
  for (const r of pending) strong.set(r.id, free().filter(i => !i.rejected.includes(r.id) && nameMatch(i.name, r.name) === 2).map(i => i.id))
  for (const r of pending) {
    const c = strong.get(r.id) || []
    if (c.length !== 1) continue
    const inv = c[0]
    // the invitee must not be the strong match of another registrant too
    if ([...strong.entries()].some(([rid, ids]) => rid !== r.id && ids.includes(inv))) continue
    byInvitee.set(inv, { regId: r.id, by: 'name' }); used.add(r.id); newLinks.push({ inviteeId: inv, attendeeId: r.id })
  }
  for (const r of regs) {
    if (used.has(r.id)) continue
    const c = free().filter(i => !i.rejected.includes(r.id)).map(i => ({ id: i.id, s: Math.max(nameMatch(i.name, r.name), roleHint(i, r) ? 1 : 0) })).filter(x => x.s > 0)
      .sort((x, y) => y.s - x.s).slice(0, 4).map(x => x.id)
    if (c.length) suggestions.set(r.id, c)
  }
  return { byInvitee, used, newLinks, suggestions }
}
/** Error text the board API returns until the access code was entered. */
export const BOARD_CODE_REQUIRED = 'נדרש קוד גישה ללוח'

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
