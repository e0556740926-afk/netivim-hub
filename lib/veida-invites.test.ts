import { describe, expect, it } from 'vitest'
import { cleanMobile, nameMatch, matchRegistrants, roleHint, effectiveStatus, mapOwner, matchPhones, planContactSync, nameKey, parseInviteePatch, parseNewInvitee, validBoardToken } from './veida-invites'

describe('Invitee board helpers', () => {
  it('normalizes Israeli mobiles and rejects everything else', () => {
    expect(cleanMobile('052-537-7803')).toBe('0525377803')
    expect(cleanMobile('+972 58-633-7890')).toBe('0586337890')
    expect(cleanMobile('535518947')).toBe('0535518947')
    expect(cleanMobile('‭054-9790629‬')).toBe('0549790629')
    expect(cleanMobile('05434937727')).toBe('')
    expect(cleanMobile('אלזער')).toBe('')
    expect(cleanMobile('03-1234567')).toBe('')
  })
  it('matches names regardless of punctuation, spacing and "הרב"', () => {
    expect(nameKey(' הרב  קניאל ')).toBe('קניאל')
    expect(nameKey('יצחק  וויברמן ')).toBe(nameKey('יצחק וויברמן'))
    expect(nameKey("אליאור פרג'יאן")).toBe('אליאור פרגיאן')
  })
  it('fills a phone only when the name points to one phone and the invitee has none', () => {
    const inv = [{ id: 1, name: 'אשר', phone: '' }, { id: 2, name: 'מנשה ביטן', phone: '' }, { id: 3, name: 'נתן', phone: '0500000000' }, { id: 4, name: 'לא קיים', phone: '' }]
    const people = [{ name: 'אשר', phone: '0547982520' }, { name: 'אשר', phone: '058-783-5393' }, { name: 'מנשה ביטן ', phone: '0525377803' }, { name: 'מנשה ביטן', phone: '052-537-7803' }, { name: 'נתן', phone: '0505770705' }]
    expect(matchPhones(inv, people)).toEqual([{ id: 2, phone: '0525377803' }])
  })
  it('a registration upgrades invited/reminded/empty but never overrides a manual answer', () => {
    expect(effectiveStatus('invited', true)).toBe('registered')
    expect(effectiveStatus(null, true)).toBe('registered')
    expect(effectiveStatus('reminded', true)).toBe('registered')
    expect(effectiveStatus('confirmed', true)).toBe('confirmed')
    expect(effectiveStatus('declined', true)).toBe('declined')
    expect(effectiveStatus('invited', false)).toBe('invited')
  })
  it('requires every field for a new invitee', () => {
    const ok = { name: 'ישראל ישראלי', role: 'רכז נוער', phone: '050-1234567', owner: 'חיים שפר', status: 'invited' }
    expect(parseNewInvitee(ok)).toMatchObject({ phone: '0501234567', owner: 'חיים שפר' })
    for (const k of Object.keys(ok)) expect(() => parseNewInvitee({ ...ok, [k]: '' })).toThrow()
    expect(() => parseNewInvitee({ ...ok, owner: 'מישהו אחר' })).toThrow()
    expect(() => parseNewInvitee({ ...ok, status: 'maybe' })).toThrow()
  })
  it('patches only what was sent and refuses to empty a required field', () => {
    expect(parseInviteePatch({ status: 'confirmed' })).toEqual({ status: 'confirmed' })
    expect(parseInviteePatch({ notes: '' })).toEqual({ notes: '' })
    expect(() => parseInviteePatch({ phone: '' })).toThrow()
    expect(() => parseInviteePatch({ role: ' ' })).toThrow()
    expect(() => parseInviteePatch({})).toThrow()
  })
  it('accepts only hex board tokens', () => {
    expect(validBoardToken('017ee8fcf259f2be1fb5d2af7306')).toBe(true)
    expect(validBoardToken('../etc')).toBe(false)
    expect(validBoardToken('abc')).toBe(false)
  })
  it('maps contact owners onto the board owners', () => {
    expect(mapOwner(' ראובן נריה שבזי')).toBe('נריה שבזי')
    expect(mapOwner('', 'אהוד סנדרוסי')).toBe('אהוד סנדרוסי')
    expect(mapOwner('מישהו')).toBe('')
  })
  it('links contacts already on the list and adds the rest once', () => {
    const inv = [{ id: 1, name: 'אשר', phone: '0547982520', contactId: null }, { id: 2, name: 'הרב קניאל', phone: '', contactId: null }, { id: 3, name: 'ישן', phone: '', contactId: 9 }]
    const contacts = [
      { id: 18, name: 'אשר', role: 'רכז', phone: '0547982520', owner: 'חיים שפר' },
      { id: 52, name: 'אשר', role: 'מנהל', phone: '058-783-5393', owner: 'חיים שפר' },
      { id: 117, name: 'הרב קניאל ', role: 'מנהל', phone: '0555620101', owner: 'אהוד סנדרוסי' },
      { id: 9, name: 'ישן', role: '', phone: '', owner: '' },
    ]
    const p = planContactSync(inv, contacts)
    expect(p.links).toEqual([{ id: 1, contactId: 18, phone: '' }, { id: 2, contactId: 117, phone: '0555620101' }])
    expect(p.inserts.map(i => i.contactId)).toEqual([52])
  })
  it('recognizes the same person under a different spelling or nickname', () => {
    expect(nameMatch('אלי דן', 'אליהו דן')).toBe(2)
    expect(nameMatch('יונתן חורוזובסקי', 'יונתן חורזבסקי')).toBe(2)
    expect(nameMatch('ראובן זיגדון', 'ראובן זגדון')).toBe(2)
    expect(nameMatch('בנימין קניקסברג', 'בנימין קניגסברג')).toBe(2)
    expect(nameMatch('הרב שאול עבדיאל', 'שאול עבדיאל')).toBe(2)
    expect(nameMatch('איציק כהן', 'יצחק כהן')).toBe(2)
  })
  it('only suggests when it may be someone else', () => {
    expect(nameMatch('דובי מירמילשטיין', 'יצחק מירמילשטיין')).toBe(1)
    expect(nameMatch('משה ממן', 'דוד ממן')).toBe(1)
    expect(nameMatch('אפרים', 'אפרים קלנטר')).toBe(1)
    expect(nameMatch('יוסי לוי', 'עמית לוי')).toBe(1)
    expect(nameMatch('יעלה אגאי', 'אמיתי ארביב')).toBe(0)
    expect(roleHint({ name: 'עומר זרקור', role: 'זרקור' }, { name: 'עומר חרמוני', role: 'מנהלת תכנית זרקור' })).toBe(true)
    expect(roleHint({ name: 'עומר כהן', role: 'רכז נוער' }, { name: 'עומר חרמוני', role: 'רכז נוער' })).toBe(false)
  })
  it('links registrants by phone, then confirmed link, then a unique strong name match', () => {
    const inv = [
      { id: 1, name: 'אלי דן', role: '', phone: '', attendeeId: null, rejected: [] },
      { id: 2, name: 'משה ממן', role: '', phone: '0585000567', attendeeId: null, rejected: [] },
      { id: 3, name: 'דובי מירמילשטיין', role: '', phone: '', attendeeId: null, rejected: [] },
      { id: 4, name: 'אלעד צדיקוב', role: '', phone: '', attendeeId: null, rejected: [70] },
    ]
    const regs = [
      { id: 52, name: 'אליהו דן', phone: '0544274131', role: '' }, { id: 51, name: 'משה ממן', phone: '058-5000567', role: '' },
      { id: 55, name: 'יצחק מירמילשטיין', phone: '0546582747', role: '' }, { id: 70, name: 'אלעד צדיקוב', phone: '0543455886', role: '' },
    ]
    const m = matchRegistrants(inv, regs)
    expect(m.byInvitee.get(2)).toEqual({ regId: 51, by: 'phone' })
    expect(m.newLinks).toEqual([{ inviteeId: 1, attendeeId: 52 }])
    expect(m.suggestions.get(55)).toEqual([3])
    expect(m.byInvitee.has(4)).toBe(false) // rejected once → never auto-linked again
  })
  it('never auto-links when two invitees share the name', () => {
    const inv = [{ id: 1, name: 'אשר כהן', role: '', phone: '', attendeeId: null, rejected: [] }, { id: 2, name: 'אשר כהן', role: '', phone: '', attendeeId: null, rejected: [] }]
    const m = matchRegistrants(inv, [{ id: 9, name: 'אשר כהן', phone: '0501111111', role: '' }])
    expect(m.newLinks).toEqual([]); expect(m.suggestions.get(9)).toEqual([1, 2])
  })
})
