"use client"
// "ועידת נתיבים" — link-only invitee board: who we invited, who owns them, and where each one stands.
// "נרשם" is pulled live from the event's registrations (matched by phone).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import '@fontsource/assistant/400.css'
import '@fontsource/assistant/600.css'
import '@fontsource/assistant/800.css'
import './veida-board.css'
import { uiMutation, uiRequest } from '@/lib/ui-request'
import { hebrewDate, isoDate, shortDate, veidaInviteMessage, weekday } from '@/lib/veida'
import { BOARD_CODE_REQUIRED, INVITE_OWNERS, INVITE_STATUSES, STATUS_LABEL, cleanMobile, type Invitee, type InviteStatus } from '@/lib/veida-invites'

type Outside = { attendeeId: number; name: string; phone: string; role: string; at: string; suggestions: { id: number; name: string; role: string; owner: string }[] }
type Summary = { total: number; companions: number; registrants: number; onList: number; staff: number; unidentified: number; manualOnly: number }
type Board = { event: { name: string; date: string | null; time: string | null }; invitees: Invitee[]; outside: Outside[]; summary?: Summary }
type Filters = { q: string; owner: string; status: string; phone: string; sort: string }
const EMPTY: Filters = { q: '', owner: '', status: '', phone: '', sort: 'name' }
const NO_OWNER = '__none'
const norm = (s: string) => s.replace(/[^֐-׿a-z0-9 ]/gi, '').replace(/\s+/g, ' ').trim().toLowerCase()
const prettyPhone = (p: string) => (p.length === 10 ? `${p.slice(0, 3)}-${p.slice(3)}` : p)
type Registration = { result: 'registered' | 'already' | 'no-phone' | 'failed'; regNo?: string } | null | undefined
/** What happened when the status became "נרשם" (the server registers them for real). */
function registrationNote(r: Registration, name: string): { text: string; err?: boolean } | null {
  if (!r) return null
  if (r.result === 'registered') return { text: `${name} נרשם/ה לוועידה ✓ (מספר ${r.regNo}) · נשלח אישור בוואטסאפ` }
  if (r.result === 'already') return { text: `${name} כבר רשום/ה לוועידה (מספר ${r.regNo})` }
  if (r.result === 'no-phone') return { text: `סומן "נרשם", אבל אין טלפון – ${name} לא נרשם/ה במערכת. הוסיפו מספר נייד והוא יירשם.`, err: true }
  return { text: `ההרשמה של ${name} במערכת לא הצליחה. נסו שוב בעוד רגע.`, err: true }
}
const inviteHref = (i: Invitee) => `https://wa.me/972${i.phone.slice(1)}?text=${encodeURIComponent(veidaInviteMessage({ name: i.name, owner: i.owner }))}`

function Mark() {
  return <svg className="vb-mark" viewBox="60 50 890 490" aria-hidden="true">
    <defs><linearGradient id="vbg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#8E6C30" /><stop offset=".55" stopColor="#C9A25E" /><stop offset=".78" stopColor="#EEDCA6" /><stop offset="1" stopColor="#B28B48" /></linearGradient></defs>
    <path fill="url(#vbg)" d="M70 60 C 340 108, 562 248, 566 400 C 568 462, 512 510, 430 532 C 482 468, 494 398, 470 328 C 436 222, 296 118, 70 60 Z" />
    <path fill="#FFFFFF" d="M942 60 C 770 100, 615 165, 518 258 C 542 282, 560 310, 572 344 C 650 225, 785 130, 942 60 Z" />
  </svg>
}
const Icon = {
  search: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>,
  call: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z" /></svg>,
  wa: <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M17.5 14.4c-.3-.1-1.8-.9-2-1-.3-.1-.5-.1-.7.1-.2.3-.8 1-.9 1.2-.2.2-.3.2-.6.1-.3-.1-1.3-.5-2.4-1.5-.9-.8-1.5-1.8-1.7-2.1-.2-.3 0-.5.1-.6l.4-.5c.2-.2.2-.3.3-.5.1-.2 0-.4 0-.5l-.9-2.2c-.2-.6-.5-.5-.7-.5h-.6c-.2 0-.5.1-.8.4-.3.3-1 1-1 2.5s1.1 2.9 1.2 3.1c.1.2 2.1 3.2 5.1 4.5.7.3 1.3.5 1.7.6.7.2 1.4.2 1.9.1.6-.1 1.8-.7 2-1.4.2-.7.2-1.3.2-1.4-.1-.2-.3-.3-.6-.4zM12 21.8c-1.8 0-3.5-.5-5-1.4l-.4-.2-3.7 1 1-3.6-.2-.4A9.8 9.8 0 1 1 12 21.8zm0-21.6A11.8 11.8 0 0 0 1.9 17.9L.2 24l6.3-1.6A11.8 11.8 0 1 0 12 .2z" /></svg>,
  trash: <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 6h18M8 6V4h8v2m-9 0 1 14h8l1-14" /></svg>,
}

/** Inline text cell: saves on blur/Enter when the value changed, reverts on failure. */
function TextCell({ value, onSave, placeholder, type = 'text', label, missing }: { value: string; onSave: (v: string) => Promise<void>; placeholder?: string; type?: string; label: string; missing?: boolean }) {
  const [v, setV] = useState(value), [busy, setBusy] = useState(false), [bad, setBad] = useState(false), focused = useRef(false)
  useEffect(() => { if (!focused.current) setV(value) }, [value])
  async function commit() {
    focused.current = false
    if (v.trim() === value.trim()) { setV(value); return }
    setBusy(true); setBad(false)
    try { await onSave(v) } catch { setBad(true); setV(value) } finally { setBusy(false) }
  }
  return <input aria-label={label} type={type} value={v} placeholder={placeholder} dir={type === 'tel' ? 'ltr' : undefined}
    className={`${busy ? 'vb-saving' : ''}${bad ? ' vb-err-cell' : ''}${missing && !v ? ' vb-missing' : ''}`}
    onFocus={() => { focused.current = true }} onChange={e => { setV(e.target.value); setBad(false) }} onBlur={commit}
    onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setV(value); focused.current = false; (e.target as HTMLInputElement).blur() } }} />
}

export default function VeidaInviteBoard({ token }: { token: string }) {
  const api = `/api/veida-board/${encodeURIComponent(token)}`
  const [data, setData] = useState<Board | null>(null), [fatal, setFatal] = useState('')
  const [f, setF] = useState<Filters>(EMPTY)
  const [adding, setAdding] = useState<null | Partial<Record<string, string>>>(null)
  const [toast, setToast] = useState<null | { text: string; err?: boolean; undo?: () => void }>(null)
  const [filling, setFilling] = useState(false)
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined), loaded = useRef(false)

  const say = useCallback((text: string, opts?: { err?: boolean; undo?: () => void }) => {
    clearTimeout(toastTimer.current); setToast({ text, ...opts }); toastTimer.current = setTimeout(() => setToast(null), opts?.undo ? 7000 : 3500)
  }, [])
  const [needCode, setNeedCode] = useState(false), [code, setCode] = useState(''), [codeErr, setCodeErr] = useState(''), [unlocking, setUnlocking] = useState(false)
  const load = useCallback(async () => {
    try { const d = await uiRequest<Board>(api, { cache: 'no-store' }); loaded.current = true; setData(d); setFatal(''); setNeedCode(false) }
    catch (e) {
      const msg = e instanceof Error ? e.message : 'לא ניתן לטעון'
      if (msg === BOARD_CODE_REQUIRED) { loaded.current = false; setData(null); setNeedCode(true); return }
      if (!loaded.current) setFatal(msg)
    }
  }, [api])
  async function unlock(e: React.FormEvent) {
    e.preventDefault(); if (unlocking) return
    setUnlocking(true); setCodeErr('')
    try { await uiMutation(`${api}/unlock`, 'POST', { code }); setCode(''); await load() }
    catch (err) { setCodeErr(err instanceof Error ? err.message : 'הקוד שגוי') } finally { setUnlocking(false) }
  }
  useEffect(() => {
    load()
    const onFocus = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onFocus); window.addEventListener('focus', onFocus)
    const t = setInterval(onFocus, 60_000)
    return () => { document.removeEventListener('visibilitychange', onFocus); window.removeEventListener('focus', onFocus); clearInterval(t) }
  }, [load])

  async function patch(id: number, fields: Partial<Record<string, string>>) {
    const before = data
    setData(d => d && { ...d, invitees: d.invitees.map(i => i.id === id ? { ...i, ...fields, ...(fields.phone !== undefined ? { phone: cleanMobile(fields.phone) || i.phone } : {}) } as Invitee : i) })
    try {
      const r = await uiMutation<{ registration?: Registration }>(api, 'PATCH', { id, ...fields }); load()
      const note = registrationNote(r?.registration, before?.invitees.find(i => i.id === id)?.name || '')
      if (note) say(note.text, { err: note.err })
    }
    catch (e) { setData(before); say(e instanceof Error ? e.message : 'השמירה נכשלה', { err: true }); throw e }
  }
  async function remove(i: Invitee) {
    setData(d => d && { ...d, invitees: d.invitees.filter(x => x.id !== i.id) })
    try {
      await uiMutation(`${api}?id=${i.id}`, 'DELETE')
      say(`${i.name} הוסר/ה מהרשימה`, { undo: async () => { setToast(null); try { await uiMutation(`${api}?id=${i.id}&restore=1`, 'DELETE'); load() } catch { say('השחזור נכשל', { err: true }) } } })
    } catch (e) { load(); say(e instanceof Error ? e.message : 'המחיקה נכשלה', { err: true }) }
  }
  async function link(inviteeId: number, attendeeId: number, action: 'link' | 'unlink', label: string) {
    try { await uiMutation(api, 'POST', { action, id: inviteeId, attendeeId }); await load(); say(label) }
    catch (e) { say(e instanceof Error ? e.message : 'הפעולה נכשלה', { err: true }) }
  }
  async function fillPhones() {
    if (filling) return
    setFilling(true)
    try { const r = await uiMutation<{ filled: number }>(api, 'POST', { action: 'fill-phones' }); await load(); say(r.filled ? `נוספו ${r.filled} מספרי טלפון מאנשי הקשר` : 'לא נמצאו מספרים חדשים להשלמה') }
    catch (e) { say(e instanceof Error ? e.message : 'הפעולה נכשלה', { err: true }) } finally { setFilling(false) }
  }

  const all = data?.invitees ?? []
  const dupNames = useMemo(() => { const c = new Map<string, number>(); for (const i of all) { const k = norm(i.name); c.set(k, (c.get(k) || 0) + 1) } return c }, [all])
  const ownerFiltered = useMemo(() => f.owner ? all.filter(i => f.owner === NO_OWNER ? !i.owner : i.owner === f.owner) : all, [all, f.owner])
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: ownerFiltered.length, none: 0, nophone: 0 }
    for (const s of INVITE_STATUSES) c[s.key] = 0
    for (const i of ownerFiltered) { c[i.status ?? 'none']++; if (!i.phone) c.nophone++ }
    return c
  }, [ownerFiltered])
  const owners = useMemo(() => {
    const m = new Map<string, { n: number; coming: number }>()
    for (const o of INVITE_OWNERS) m.set(o, { n: 0, coming: 0 })
    for (const i of all) { const k = i.owner || NO_OWNER; const v = m.get(k) || { n: 0, coming: 0 }; v.n++; if (i.status === 'registered' || i.status === 'confirmed') v.coming++; m.set(k, v) }
    return [...m.entries()].filter(([k, v]) => v.n > 0 || k !== NO_OWNER)
  }, [all])
  const shown = useMemo(() => {
    const q = norm(f.q), qd = f.q.replace(/\D/g, '')
    const r = ownerFiltered.filter(i =>
      (!q || norm(`${i.name} ${i.role} ${i.notes}`).includes(q) || (qd.length >= 3 && i.phone.includes(qd))) &&
      (!f.status || (f.status === 'none' ? !i.status : i.status === f.status)) &&
      (!f.phone || (f.phone === 'missing' ? !i.phone : f.phone === 'has' ? !!i.phone : f.phone === 'reg' ? i.registered : !i.registered)))
    const order: Record<string, number> = Object.fromEntries(INVITE_STATUSES.map((s, n) => [s.key, n]))
    const by: Record<string, (a: Invitee, b: Invitee) => number> = {
      name: (a, b) => a.name.localeCompare(b.name, 'he'),
      owner: (a, b) => (a.owner || 'ת').localeCompare(b.owner || 'ת', 'he') || a.name.localeCompare(b.name, 'he'),
      status: (a, b) => (order[a.status ?? ''] ?? 9) - (order[b.status ?? ''] ?? 9) || a.name.localeCompare(b.name, 'he'),
      recent: (a, b) => b.id - a.id,
    }
    return [...r].sort(by[f.sort] || by.name)
  }, [ownerFiltered, f])
  const filtered = f.q || f.status || f.phone || f.owner

  function exportCsv() {
    const rows = [['שם', 'תפקיד', 'טלפון', 'אחראי', 'סטטוס', 'רשום במערכת', 'הערות'], ...shown.map(i => [i.name, i.role, i.phone, i.owner, i.status ? STATUS_LABEL[i.status] : '', i.registered ? 'כן' : '', i.notes])]
    const csv = '﻿' + rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n')
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = 'ועידת-נתיבים-מוזמנים.csv'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }

  if (needCode) return <div className="vb-root" dir="rtl"><div className="vb-frame" aria-hidden="true" /><div className="vb-fatal"><Mark /><h1>ניהול מוזמנים</h1>
    <p>הלוח מכיל פרטים אישיים של מוזמנים. הזינו את קוד הגישה שקיבלתם.</p>
    <form onSubmit={unlock} style={{ display: 'grid', gap: 10, maxWidth: 260, margin: '18px auto 0' }}>
      <input aria-label="קוד גישה" inputMode="numeric" autoComplete="one-time-code" dir="ltr" value={code} onChange={e => { setCode(e.target.value); setCodeErr('') }}
        style={{ textAlign: 'center', fontSize: 22, letterSpacing: '.3em', padding: '10px 12px', borderRadius: 10, border: '1px solid rgba(201,162,94,.6)', background: 'transparent', color: 'inherit' }} autoFocus />
      <button type="submit" disabled={unlocking || code.replace(/\D/g, '').length < 4} style={{ padding: '10px 14px', borderRadius: 10, border: 0, background: '#C9A25E', color: '#0f2335', fontWeight: 700, cursor: 'pointer' }}>{unlocking ? 'בודק…' : 'כניסה'}</button>
      {codeErr && <p role="alert" style={{ color: '#ffb4a8', margin: 0 }}>{codeErr}</p>}
    </form></div></div>
  if (fatal) return <div className="vb-root" dir="rtl"><div className="vb-frame" aria-hidden="true" /><div className="vb-fatal"><Mark /><h1>הקישור אינו זמין</h1><p>{fatal}</p></div></div>
  const iso = isoDate(data?.event.date)
  const setFilter = (k: keyof Filters, v: string) => setF(s => ({ ...s, [k]: s[k] === v && k !== 'q' && k !== 'sort' ? '' : v }))

  return <div className="vb-root" dir="rtl">
    <div className="vb-frame" aria-hidden="true" />
    <div className="vb-wrap">
      <header className="vb-head">
        <div className="vb-brand"><Mark /><div><p className="vb-eyebrow">מרכז נתיבים · אגף שטח וקהילות</p><h1 className="vb-title">ועידת <b>נתיבים</b></h1><p className="vb-sub">ניהול מוזמנים ומעקב הגעה</p></div></div>
        {iso && <div className="vb-when"><span>יום {weekday(iso)}</span><span>{hebrewDate(iso)}</span><span>{shortDate(iso)}</span>{data?.event.time && <span>{data.event.time}</span>}</div>}
      </header>

      {!data ? <div className="vb-loading">טוען את רשימת המוזמנים…</div> : <>
        <section className="vb-stats" aria-label="סיכום לפי סטטוס">
          <button className={`vb-stat total${!f.status && !f.phone ? ' on' : ''}`} onClick={() => setF(s => ({ ...s, status: '', phone: '' }))}><b>{counts.all}</b><span>סה״כ מוזמנים</span></button>
          {INVITE_STATUSES.map(s => <button key={s.key} className={`vb-stat${f.status === s.key ? ' on' : ''}`} aria-pressed={f.status === s.key} onClick={() => setFilter('status', s.key)}><b>{counts[s.key]}</b><span><i className="vb-dot" data-s={s.key} />{s.label}</span></button>)}
          <button className={`vb-stat${f.status === 'none' ? ' on' : ''}`} aria-pressed={f.status === 'none'} onClick={() => setFilter('status', 'none')}><b>{counts.none}</b><span><i className="vb-dot" data-s="" />ללא סטטוס</span></button>
          <button className={`vb-stat${f.phone === 'missing' ? ' on' : ''}`} aria-pressed={f.phone === 'missing'} onClick={() => setFilter('phone', 'missing')}><b>{counts.nophone}</b><span><i className="vb-dot" data-s="nophone" />חסר טלפון</span></button>
        </section>

        {data.summary && <p className="vb-recon">
          <b>בדף ההרשמה במערכת: {data.summary.total}</b>
          <span>{data.summary.registrants} נרשמים{data.summary.companions ? ` + ${data.summary.companions} מלווים` : ''}</span>
          <span>מתוכם ברשימה: {data.summary.onList}</span>
          {data.summary.staff > 0 && <span>צוות נתיבים: {data.summary.staff}</span>}
          {data.summary.unidentified > 0 && <span>לא זוהו: {data.summary.unidentified}</span>}
          {data.summary.manualOnly > 0 && <button className="vb-clear" onClick={() => setF(s => ({ ...s, status: 'registered', phone: 'notreg' }))}>סומנו "נרשם" ידנית ולא נמצאו בדף ההרשמה: {data.summary.manualOnly}</button>}
        </p>}
        <nav className="vb-owners" aria-label="סינון לפי אחראי">
          {owners.map(([o, v]) => <button key={o} className={`vb-chip${f.owner === o ? ' on' : ''}`} aria-pressed={f.owner === o} onClick={() => setFilter('owner', o)}>{o === NO_OWNER ? 'ללא אחראי' : o}<small>{v.n} · {v.coming} מגיעים</small></button>)}
        </nav>

        <div className="vb-tools">
          <label className="vb-search">{Icon.search}<input type="search" placeholder="חיפוש שם, תפקיד, טלפון…" value={f.q} onChange={e => setF(s => ({ ...s, q: e.target.value }))} aria-label="חיפוש" /></label>
          <select value={f.owner} onChange={e => setF(s => ({ ...s, owner: e.target.value }))} aria-label="אחראי"><option value="">כל האחראים</option>{INVITE_OWNERS.map(o => <option key={o}>{o}</option>)}<option value={NO_OWNER}>ללא אחראי</option></select>
          <select value={f.status} onChange={e => setF(s => ({ ...s, status: e.target.value }))} aria-label="סטטוס"><option value="">כל הסטטוסים</option>{INVITE_STATUSES.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}<option value="none">ללא סטטוס</option></select>
          <select value={f.phone} onChange={e => setF(s => ({ ...s, phone: e.target.value }))} aria-label="טלפון והרשמה"><option value="">טלפון והרשמה — הכל</option><option value="has">יש טלפון</option><option value="missing">חסר טלפון</option><option value="reg">רשום בדף ההרשמה</option><option value="notreg">לא רשום בדף ההרשמה</option></select>
          <select value={f.sort} onChange={e => setF(s => ({ ...s, sort: e.target.value }))} aria-label="מיון"><option value="name">מיון: שם</option><option value="owner">מיון: אחראי</option><option value="status">מיון: סטטוס</option><option value="recent">מיון: נוספו לאחרונה</option></select>
          <button className="vb-btn vb-ghost" onClick={fillPhones} aria-disabled={filling}>{filling ? 'משלים…' : 'השלמת טלפונים מאנשי קשר'}</button>
          <button className="vb-btn vb-ghost" onClick={exportCsv}>ייצוא</button>
          <button className="vb-btn vb-primary" onClick={() => setAdding({ status: 'invited' })}>+ מוזמן חדש</button>
        </div>

        <p className="vb-count" aria-live="polite">מוצגים {shown.length} מתוך {all.length}{filtered && <button className="vb-clear" onClick={() => setF(EMPTY)}>ניקוי סינון</button>}</p>

        <div className="vb-list" role="table" aria-label="מוזמנים">
          <div className="vb-row vb-th" role="row">
            <span role="columnheader"><button onClick={() => setF(s => ({ ...s, sort: 'name' }))}>שם</button></span><span role="columnheader">תפקיד</span><span role="columnheader">טלפון</span>
            <span role="columnheader"><button onClick={() => setF(s => ({ ...s, sort: 'owner' }))}>אחראי</button></span><span role="columnheader"><button onClick={() => setF(s => ({ ...s, sort: 'status' }))}>סטטוס</button></span><span role="columnheader">הערות</span><span />
          </div>
          {shown.length === 0 && <div className="vb-empty">{all.length ? 'אין מוזמנים שמתאימים לסינון' : 'עוד אין מוזמנים — הוסיפו את הראשון'}</div>}
          {shown.map(i => <div className="vb-row" role="row" key={i.id}>
            <div className="vb-c-name" role="cell">
              <div className="vb-name">{i.name}
                <div>{!i.registered && i.status === 'registered' && <span className="vb-tag warn" title="הסטטוס נבחר ידנית — לא נמצאה הרשמה בדף ההרשמה">סומן ידנית · לא בדף ההרשמה</span>}
                  {i.registered && <span className="vb-tag" title={i.registeredAt ? `נרשם ב-${new Date(i.registeredAt).toLocaleDateString('he-IL')}` : ''}>✓ רשום בדף ההרשמה{i.registeredAs && <> · בשם {i.registeredAs}</>}
                  {i.linkedBy === 'name' && i.registeredId && <button className="vb-unlink" title="זה לא אותו אדם — לבטל את הקישור" aria-label={`ביטול הקישור של ${i.name} לנרשם ${i.registeredAs || ''}`} onClick={() => link(i.id, i.registeredId!, 'unlink', 'הקישור בוטל')}>✕</button>}</span>}
                  {(dupNames.get(norm(i.name)) || 0) > 1 && <span className="vb-tag dup">שם כפול</span>}
                  {i.source === 'contacts' && <span className="vb-tag src">מאנשי קשר</span>}</div>
              </div>
            </div>
            <div className="vb-cell vb-c-role" role="cell"><TextCell label={`תפקיד של ${i.name}`} value={i.role} placeholder="תפקיד" missing onSave={v => patch(i.id, { role: v })} /></div>
            <div className="vb-cell vb-phone" role="cell">
              <TextCell label={`טלפון של ${i.name}`} type="tel" value={i.phone ? prettyPhone(i.phone) : ''} placeholder="הוספת טלפון" missing onSave={v => patch(i.id, { phone: v })} />
              {i.phone && <><a className="vb-ico" href={`tel:${i.phone}`} aria-label={`חיוג ל${i.name}`}>{Icon.call}</a><a className="vb-ico" href={inviteHref(i)} target="_blank" rel="noreferrer" title="שליחת הזמנה להרשמה דרך הבוט" aria-label={`שליחת הזמנה בוואטסאפ ל${i.name}`}>{Icon.wa}</a></>}
            </div>
            <div className="vb-cell" role="cell"><select aria-label={`אחראי על ${i.name}`} value={i.owner} className={i.owner ? '' : 'vb-missing'} onChange={e => patch(i.id, { owner: e.target.value }).catch(() => { })}>
              {!i.owner && <option value="">בחירת אחראי</option>}{INVITE_OWNERS.map(o => <option key={o}>{o}</option>)}</select></div>
            <div className="vb-cell" role="cell"><select aria-label={`סטטוס של ${i.name}`} className="vb-st" data-s={i.status ?? ''} value={i.status ?? ''} onChange={e => patch(i.id, { status: e.target.value as InviteStatus }).catch(() => { })}>
              {!i.status && <option value="">בחירת סטטוס</option>}{INVITE_STATUSES.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}</select></div>
            <div className="vb-cell vb-c-notes" role="cell"><TextCell label={`הערות על ${i.name}`} value={i.notes} placeholder="הערה" onSave={v => patch(i.id, { notes: v })} /></div>
            <div className="vb-c-del" role="cell"><button className="vb-ico vb-del" aria-label={`הסרת ${i.name}`} title="הסרה מהרשימה" onClick={() => remove(i)}>{Icon.trash}</button></div>
          </div>)}
        </div>

        {data.outside.length > 0 && <details className="vb-out" open>
          <summary>נרשמו בדף ההרשמה ולא זוהו ברשימת המוזמנים ({data.outside.length})<small>מלווים ואנשי הצוות לא מוצגים כאן</small></summary>
          <ul>{data.outside.map(o => <li key={o.attendeeId}>
            <span className="vb-out-who"><b>{o.name}</b>{o.phone && <em>{prettyPhone(o.phone)}</em>}{o.role && <small>{o.role}</small>}</span>
            <span className="vb-out-act">
              {o.suggestions.map(c => <button key={c.id} className="vb-btn vb-sugg" onClick={() => link(c.id, o.attendeeId, 'link', `${o.name} קושר/ה ל${c.name}`)} title={[c.role, c.owner].filter(Boolean).join(' · ')}>זה {c.name}?</button>)}
              <button className="vb-btn vb-ghost" onClick={() => setAdding({ name: o.name, phone: o.phone, role: o.role, status: 'registered' })}>הוספה לרשימה</button>
            </span></li>)}</ul>
        </details>}
      </>}
    </div>

    {adding && <AddSheet initial={adding} onClose={() => setAdding(null)} onSave={async v => { const r = await uiMutation<{ registration?: Registration }>(api, 'POST', v); setAdding(null); await load(); const note = registrationNote(r?.registration, v.name); say(note?.text || `${v.name} נוסף/ה לרשימה`, { err: note?.err }) }} />}
    {toast && <div className={`vb-toast${toast.err ? ' err' : ''}`} role="status">{toast.text}{toast.undo && <button onClick={toast.undo}>ביטול</button>}</div>}
  </div>
}

function AddSheet({ initial, onClose, onSave }: { initial: Partial<Record<string, string>>; onClose: () => void; onSave: (v: Record<string, string>) => Promise<void> }) {
  const [v, setV] = useState<Record<string, string>>({ name: '', role: '', phone: '', owner: '', status: '', notes: '', ...initial } as Record<string, string>)
  const [bad, setBad] = useState<Record<string, string>>({}), [busy, setBusy] = useState(false), [err, setErr] = useState('')
  const first = useRef<HTMLInputElement>(null), onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => {
    first.current?.focus()
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onCloseRef.current() }
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k)
  }, [])
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => { setV(s => ({ ...s, [k]: e.target.value })); setBad(b => ({ ...b, [k]: '' })) }
  async function submit(e: React.FormEvent) {
    e.preventDefault(); if (busy) return
    const b: Record<string, string> = {}
    if (v.name.trim().length < 2) b.name = 'נא למלא שם'
    if (!v.role.trim()) b.role = 'נא למלא תפקיד'
    if (!cleanMobile(v.phone)) b.phone = 'נא למלא מספר נייד תקין'
    if (!v.owner) b.owner = 'נא לבחור אחראי'
    if (!v.status) b.status = 'נא לבחור סטטוס'
    setBad(b); if (Object.keys(b).length) return
    setBusy(true); setErr('')
    try { await onSave(v) } catch (x) { setErr(x instanceof Error ? x.message : 'השמירה נכשלה') } finally { setBusy(false) }
  }
  const L = (k: string, label: string, input: React.ReactNode, full?: boolean) => <div className={full ? 'full' : ''}><label htmlFor={`vb-${k}`}>{label}{k !== 'notes' && <i> *</i>}</label>{input}{bad[k] && <span className="vb-ferr" role="alert">{bad[k]}</span>}</div>
  return <div className="vb-scrim" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
    <form className="vb-sheet" role="dialog" aria-modal="true" aria-labelledby="vb-add-t" onSubmit={submit} noValidate>
      <h2 id="vb-add-t">מוזמן חדש</h2><p className="vb-hint">כל השדות המסומנים חובה</p>
      <div className="vb-form">
        {L('name', 'שם מלא', <input id="vb-name" ref={first} value={v.name} onChange={set('name')} autoComplete="off" />)}
        {L('phone', 'טלפון נייד', <input id="vb-phone" type="tel" dir="ltr" inputMode="tel" value={v.phone} onChange={set('phone')} placeholder="05X-XXXXXXX" />)}
        {L('role', 'תפקיד', <input id="vb-role" value={v.role} onChange={set('role')} placeholder="תפקיד וארגון" />, true)}
        {L('owner', 'אחראי', <select id="vb-owner" value={v.owner} onChange={set('owner')}><option value="">בחירה…</option>{INVITE_OWNERS.map(o => <option key={o}>{o}</option>)}</select>)}
        {L('status', 'סטטוס', <select id="vb-status" value={v.status} onChange={set('status')}><option value="">בחירה…</option>{INVITE_STATUSES.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}</select>)}
        {L('notes', 'הערות (לא חובה)', <textarea id="vb-notes" value={v.notes} onChange={set('notes')} />, true)}
      </div>
      {err && <p className="vb-formerr" role="alert">{err}</p>}
      <div className="vb-actions"><button type="submit" className="vb-btn vb-primary" aria-disabled={busy}>{busy ? 'שומר…' : 'הוספה לרשימה'}</button><button type="button" className="vb-btn vb-ghost" onClick={onClose}>ביטול</button></div>
    </form>
  </div>
}
