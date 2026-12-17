"use client"
import { useEffect, useMemo, useState } from "react"
import { uiRequest, uiMutation } from "@/lib/ui-request"
import { useUrlState } from "@/lib/use-url-state"
import WorkspaceHeader from "@/components/ui/WorkspaceHeader"
import Button from "@/components/ui/Button"
import Modal from "@/components/ui/Modal"
import ErrorState from "@/components/ui/ErrorState"
import { SkeletonCard } from "@/components/ui/Skeleton"
import { useToast } from "@/components/ui/Toast"
import { exportToCsv } from "@/lib/csv-export"
import { InputClass } from "@/components/events/shared"

/**
 * The registrants page: every registrant of every event in one table —
 * search, filters (including the event's own form answers), add/edit,
 * arrival marking, Excel export, and (managers only) moving registrants
 * into leads, with or without a coordinator.
 */

type Attendee = any
type Field = { id: string; label: string; type?: string; options?: string[] }

const BASE_FIELDS = new Set(["name", "phone", "email"])
const SOURCE_LABEL: Record<string, string> = {
  registration: "טופס הרשמה", manual: "הוספה ידנית", whatsapp: "וואטסאפ", companion: "מלווה",
  invite: "הזמנה אישית", bot: "בוט", import: "ייבוא",
}
const STATUS_LABEL: Record<string, string> = { registered: "נרשם", waitlisted: "רשימת המתנה", arrived: "הגיע", declined: "בוטל" }
const STATUS_STYLE: Record<string, string> = {
  registered: "bg-[#eaf1e7] text-[#28634e]", waitlisted: "bg-[#FFFBEB] text-[#92400E]",
  arrived: "bg-[#193d33] text-white", declined: "bg-[#f8e9ea] text-[#a74450]",
}
const CHUNK = 3

function statusOf(a: Attendee): string {
  if (a.declined_at) return "declined"
  if (a.checked_in) return "arrived"
  if (a.waitlisted) return "waitlisted"
  return "registered"
}
function answerText(v: any): string {
  if (v === true) return "כן"
  if (v === false) return "לא"
  if (Array.isArray(v)) return v.join(", ")
  return v == null ? "" : String(v)
}
function fieldsOf(a: Attendee): Field[] {
  return ((a.registration_fields || []) as Field[]).filter(f => f?.id && !BASE_FIELDS.has(f.id))
}
const fmtDate = (d: any) => d ? new Date(d).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem" }) : ""

export default function AttendeesWorkspace({ base }: { base: "/admin" | "/coord" }) {
  const { success, error: showError } = useToast()
  const [rows, setRows] = useState<Attendee[]>([])
  const [events, setEvents] = useState<any[]>([])
  const [coordinators, setCoordinators] = useState<any[]>([])
  const [canMove, setCanMove] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)

  const [eventId, setEventId] = useUrlState("event")
  const [status, setStatus] = useUrlState("status")
  const [leadFilter, setLeadFilter] = useUrlState("lead")
  const [inviter, setInviter] = useState("")
  const [source, setSource] = useState("")
  const [search, setSearch] = useState("")
  const [answerFilters, setAnswerFilters] = useState<Record<string, string>>({})
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [busy, setBusy] = useState(false)

  const [editing, setEditing] = useState<Attendee | null>(null)
  const [editForm, setEditForm] = useState({ name: "", phone: "", email: "" })
  const [adding, setAdding] = useState(false)
  const [addForm, setAddForm] = useState({ event_id: "", name: "", phone: "", email: "" })
  const [moveIds, setMoveIds] = useState<number[] | null>(null)
  const [moveCoord, setMoveCoord] = useState("")
  const [moveProgress, setMoveProgress] = useState<{ done: number; total: number; ok: number; skipped: number; failed: number } | null>(null)

  async function load() {
    setLoadError(false)
    try {
      const d = await uiRequest("/api/attendees")
      setRows(d.attendees || []); setEvents(d.events || []); setCoordinators(d.coordinators || []); setCanMove(!!d.canMoveToLeads)
    } catch { setLoadError(true) }
    finally { setLoading(false) }
  }
  useEffect(() => { load() }, [])
  useEffect(() => { setAnswerFilters({}); setSelected(new Set()) }, [eventId])

  // Form fields of the chosen event — become columns and filters.
  const eventFields: Field[] = useMemo(() => {
    if (!eventId) return []
    const seen = new Map<string, Field>()
    for (const a of rows) if (String(a.event_id) === eventId) for (const f of fieldsOf(a)) if (!seen.has(f.id)) seen.set(f.id, f)
    return Array.from(seen.values())
  }, [rows, eventId])

  // Values offered for each field filter (select / checkbox fields, or a short list of distinct answers).
  const fieldChoices = useMemo(() => {
    const out: Record<string, string[]> = {}
    for (const f of eventFields) {
      const vals = new Set<string>()
      for (const a of rows) if (String(a.event_id) === eventId) { const t = answerText(a.registration_answers?.[f.id]).trim(); if (t) vals.add(t) }
      if (f.type === "select" || f.type === "checkbox" || f.type === "radio" || vals.size <= 15) out[f.id] = Array.from(vals).sort((x, y) => x.localeCompare(y, "he"))
    }
    return out
  }, [eventFields, rows, eventId])

  const inviters = useMemo(() => Array.from(new Set(rows.map(a => a.inviter_name).filter(Boolean))).sort(), [rows])
  const sources = useMemo(() => Array.from(new Set(rows.map(a => a.source).filter(Boolean))), [rows])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    const qDigits = q.replace(/\D/g, "")
    return rows.filter(a => {
      if (eventId && String(a.event_id) !== eventId) return false
      if (status && statusOf(a) !== status) return false
      if (leadFilter === "moved" && !a.lead_id) return false
      if (leadFilter === "not" && a.lead_id) return false
      if (inviter === "__none" ? !!a.inviter_name : inviter && a.inviter_name !== inviter) return false
      if (source && a.source !== source) return false
      for (const [fid, v] of Object.entries(answerFilters)) if (v && answerText(a.registration_answers?.[fid]).trim() !== v) return false
      if (q) {
        const hay = [a.name, a.email, a.event_name, a.inviter_name, ...Object.values(a.registration_answers || {}).map(answerText)].join(" ").toLowerCase()
        const phoneHit = qDigits.length >= 3 && String(a.phone || "").replace(/\D/g, "").includes(qDigits)
        if (!hay.includes(q) && !phoneHit) return false
      }
      return true
    })
  }, [rows, eventId, status, leadFilter, inviter, source, answerFilters, search])

  const stats = useMemo(() => ({
    total: filtered.length,
    arrived: filtered.filter(a => a.checked_in).length,
    waitlisted: filtered.filter(a => a.waitlisted && !a.declined_at).length,
    moved: filtered.filter(a => a.lead_id).length,
  }), [filtered])

  const allSelected = filtered.length > 0 && filtered.every(a => selected.has(a.id))
  const filtersOn = !!(eventId || status || leadFilter || inviter || source || search || Object.values(answerFilters).some(Boolean))
  function clearFilters() { setEventId(""); setStatus(""); setLeadFilter(""); setInviter(""); setSource(""); setSearch(""); setAnswerFilters({}) }
  function toggle(id: number) { setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n }) }
  function toggleAll() { setSelected(allSelected ? new Set() : new Set(filtered.map(a => a.id))) }

  // ── Export ────────────────────────────────────────────────
  function doExport() {
    const list = selected.size ? filtered.filter(a => selected.has(a.id)) : filtered
    if (!list.length) return
    const labels: string[] = []
    for (const a of list) for (const f of fieldsOf(a)) if (!labels.includes(f.label)) labels.push(f.label)
    const out = list.map(a => {
      const r: Record<string, any> = {
        "שם": a.name, "טלפון": a.phone, "מייל": a.email, "אירוע": a.event_name, "סטטוס": STATUS_LABEL[statusOf(a)],
        "הגיע": a.checked_in ? "כן" : "לא", "מזמין": a.inviter_name || "", "מקור": SOURCE_LABEL[a.source] || a.source || "",
        "קבוצת פרסום": a.channel_name || "", "מלווה של": a.companion_of_name || "", "תאריך הרשמה": fmtDate(a.created_at),
        "הסכמה לדיוור": a.marketing_opt_in ? "כן" : "לא", "הועבר ללידים": a.lead_id ? "כן" : "לא", "רכז הליד": a.lead_owner || "",
      }
      for (const l of labels) {
        const f = fieldsOf(a).find(x => x.label === l)
        r[l] = f ? answerText(a.registration_answers?.[f.id]) : ""
      }
      return r
    })
    const ev = events.find(e => String(e.id) === eventId)
    exportToCsv(`נרשמים${ev ? `-${ev.name}` : ""}-${new Date().toISOString().slice(0, 10)}`, out)
  }

  // ── Bulk actions ─────────────────────────────────────────
  async function bulk(kind: "arrive" | "unarrive" | "promote" | "delete") {
    const ids = Array.from(selected)
    if (!ids.length || busy) return
    if (kind === "delete" && !confirm(`למחוק ${ids.length} נרשמים? אי אפשר לבטל את המחיקה.`)) return
    setBusy(true)
    try {
      if (kind === "delete") await uiMutation("/api/attendees", "DELETE", { ids })
      else if (kind === "promote") await uiMutation("/api/attendees", "PATCH", { ids, promote: true })
      else await uiMutation("/api/attendees", "PATCH", { ids, checked_in: kind === "arrive" })
      success(kind === "delete" ? `נמחקו ${ids.length} נרשמים` : `עודכנו ${ids.length} נרשמים`)
      setSelected(new Set()); await load()
    } catch (e) { showError(e instanceof Error ? e.message : "הפעולה לא הושלמה") }
    finally { setBusy(false) }
  }

  // ── Single registrant ────────────────────────────────────
  function openEdit(a: Attendee) { setEditing(a); setEditForm({ name: a.name || "", phone: a.phone || "", email: a.email || "" }) }
  async function saveEdit() {
    if (!editing || !editForm.name.trim()) return
    setBusy(true)
    try {
      await uiMutation(`/api/events/${editing.event_id}/attendees`, "PATCH", { id: editing.id, ...editForm, name: editForm.name.trim() })
      success("הפרטים נשמרו"); setEditing(null); await load()
    } catch (e) { showError(e instanceof Error ? e.message : "השמירה לא הושלמה") }
    finally { setBusy(false) }
  }
  async function setArrived(a: Attendee, v: boolean) {
    try {
      await uiMutation(`/api/events/${a.event_id}/attendees`, "PATCH", { id: a.id, checked_in: v })
      setRows(list => list.map(x => x.id === a.id ? { ...x, checked_in: v } : x))
      if (editing?.id === a.id) setEditing({ ...a, checked_in: v })
    } catch (e) { showError(e instanceof Error ? e.message : "העדכון לא הושלם") }
  }
  async function promote(a: Attendee) {
    try { await uiMutation(`/api/events/${a.event_id}/attendees`, "PATCH", { id: a.id, promote: true }); success("אושר מרשימת ההמתנה"); setEditing(null); await load() }
    catch (e) { showError(e instanceof Error ? e.message : "העדכון לא הושלם") }
  }
  async function removeOne(a: Attendee) {
    if (!confirm(`למחוק את ${a.name}? אי אפשר לבטל את המחיקה.`)) return
    try { await uiMutation(`/api/events/${a.event_id}/attendees`, "DELETE", { id: a.id }); success("הנרשם נמחק"); setEditing(null); await load() }
    catch (e) { showError(e instanceof Error ? e.message : "המחיקה לא הושלמה") }
  }
  async function addOne() {
    if (!addForm.event_id || !addForm.name.trim()) return
    setBusy(true)
    try {
      const d = await uiMutation(`/api/events/${addForm.event_id}/attendees`, "POST", { name: addForm.name.trim(), phone: addForm.phone, email: addForm.email })
      success(d?.waitlisted ? "נוסף לרשימת ההמתנה (האירוע מלא)" : "הנרשם נוסף")
      setAdding(false); setAddForm(f => ({ ...f, name: "", phone: "", email: "" })); await load()
    } catch (e) { showError(e instanceof Error ? e.message : "ההוספה לא הושלמה") }
    finally { setBusy(false) }
  }

  // ── Move to leads ────────────────────────────────────────
  const moveList = useMemo(() => (moveIds || []).map(id => rows.find(a => a.id === id)).filter(Boolean) as Attendee[], [moveIds, rows])
  const moveEligible = moveList.filter(a => !a.lead_id && String(a.phone || "").replace(/\D/g, ""))
  const moveNoConsent = moveEligible.filter(a => !a.marketing_opt_in).length
  function openMove(ids: number[]) { setMoveIds(ids); setMoveCoord(""); setMoveProgress(null) }
  async function runMove() {
    const ids = moveEligible.map(a => a.id)
    if (!ids.length) return
    const p = { done: 0, total: ids.length, ok: 0, skipped: 0, failed: 0 }
    setMoveProgress({ ...p })
    for (let i = 0; i < ids.length; i += CHUNK) {
      const part = ids.slice(i, i + CHUNK)
      try {
        const d = await uiMutation("/api/attendees/to-leads", "POST", { ids: part, coordinator_id: moveCoord ? Number(moveCoord) : null })
        for (const r of d.results || []) { if (r.ok) p.ok++; else if (r.skipped) p.skipped++; else p.failed++ }
      } catch { p.failed += part.length }
      p.done += part.length
      setMoveProgress({ ...p })
    }
    await load()
    setSelected(new Set())
    if (p.failed) showError(`הועברו ${p.ok} · נכשלו ${p.failed}${p.skipped ? ` · דולגו ${p.skipped}` : ""}`)
    else success(`הועברו ${p.ok} נרשמים ללידים${p.skipped ? ` · דולגו ${p.skipped}` : ""}`)
  }
  const moving = !!moveProgress && moveProgress.done < moveProgress.total

  if (loadError) return <div className="p-6"><ErrorState retry={load} /></div>

  const sel = "ui-input text-sm"
  return (
    <div className="ui-page fade-up">
      <WorkspaceHeader title="נרשמים לאירועים" parent={{ label: "אירועים", href: `${base}/events` }}
        description={`${rows.length} נרשמים ב-${new Set(rows.map(a => a.event_id)).size} אירועים · חיפוש, עריכה, ייצוא והעברה ללידים`}
        actions={<>
          <Button variant="secondary" onClick={doExport} disabled={!filtered.length}>{selected.size ? `ייצוא ${selected.size} נבחרים לאקסל` : "ייצוא לאקסל"}</Button>
          {canMove && <Button variant="secondary" disabled={!filtered.some(a => !a.lead_id)} onClick={() => openMove(filtered.map(a => a.id))}>העברת כל המסוננים ללידים</Button>}
          <Button onClick={() => { setAdding(true); setAddForm(f => ({ ...f, event_id: eventId || f.event_id || String(events[0]?.id || "") })) }}>+ נרשם חדש</Button>
        </>} />

      <div className="ui-stat-grid">
        <div className="ui-card ui-stat"><small>נרשמים בתצוגה</small><strong>{stats.total}</strong></div>
        <div className="ui-card ui-stat"><small>הגיעו</small><strong>{stats.arrived}</strong></div>
        <div className="ui-card ui-stat"><small>ברשימת המתנה</small><strong>{stats.waitlisted}</strong></div>
        <div className="ui-card ui-stat"><small>הועברו ללידים</small><strong>{stats.moved}</strong></div>
      </div>

      {/* Filters */}
      <div className="ui-card p-3 mb-3 space-y-2">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2">
          <input className="ui-input lg:col-span-2" type="search" aria-label="חיפוש נרשם" placeholder="חיפוש שם, טלפון, מייל או תשובה בטופס…" value={search} onChange={e => setSearch(e.target.value)} />
          <select className={sel} aria-label="אירוע" value={eventId} onChange={e => setEventId(e.target.value)}>
            <option value="">כל האירועים</option>
            {events.map(e => <option key={e.id} value={String(e.id)}>{e.name}{e.date ? ` · ${fmtDate(e.date)}` : ""}</option>)}
          </select>
          <select className={sel} aria-label="סטטוס" value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">כל הסטטוסים</option>
            {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <select className={sel} aria-label="מזמין" value={inviter} onChange={e => setInviter(e.target.value)}>
            <option value="">כל המזמינים</option>
            <option value="__none">בלי מזמין</option>
            {inviters.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
          <select className={sel} aria-label="לידים" value={leadFilter} onChange={e => setLeadFilter(e.target.value)}>
            <option value="">לידים: הכל</option>
            <option value="not">לא הועברו ללידים</option>
            <option value="moved">הועברו ללידים</option>
          </select>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select className={sel} aria-label="מקור" value={source} onChange={e => setSource(e.target.value)}>
            <option value="">כל המקורות</option>
            {sources.map(s => <option key={s} value={s}>{SOURCE_LABEL[s] || s}</option>)}
          </select>
          {eventFields.filter(f => fieldChoices[f.id]?.length).map(f => (
            <select key={f.id} className={sel} aria-label={f.label} value={answerFilters[f.id] || ""} onChange={e => setAnswerFilters(s => ({ ...s, [f.id]: e.target.value }))}>
              <option value="">{f.label}: הכל</option>
              {fieldChoices[f.id].map(v => <option key={v} value={v}>{v}</option>)}
            </select>
          ))}
          {!eventId && <span className="ui-note">בחרו אירוע כדי לסנן ולהציג לפי שדות הטופס שלו</span>}
          {filtersOn && <button type="button" className="text-xs text-[#28634e] underline mr-auto" onClick={clearFilters}>ניקוי סינון</button>}
        </div>
      </div>

      {/* Bulk toolbar */}
      {selected.size > 0 && (
        <div className="flex items-center gap-2 flex-wrap bg-[#193d33] text-white rounded-[10px] px-3.5 py-2.5 mb-3">
          <span className="text-sm font-semibold">{selected.size} נבחרו</span>
          <button disabled={busy} onClick={() => bulk("arrive")} className="px-3 py-1.5 rounded-[7px] text-xs font-bold bg-white text-[#193d33] disabled:opacity-40">סימון הגעה</button>
          <button disabled={busy} onClick={() => bulk("unarrive")} className="px-3 py-1.5 rounded-[7px] text-xs font-bold bg-white/15 hover:bg-white/25">ביטול הגעה</button>
          <button disabled={busy} onClick={() => bulk("promote")} className="px-3 py-1.5 rounded-[7px] text-xs font-bold bg-white/15 hover:bg-white/25">אישור מרשימת המתנה</button>
          {canMove && <button disabled={busy} onClick={() => openMove(Array.from(selected))} className="px-3 py-1.5 rounded-[7px] text-xs font-bold bg-[#dbe6ce] text-[#193d33]">העברה ללידים</button>}
          <button disabled={busy} onClick={() => bulk("delete")} className="px-3 py-1.5 rounded-[7px] text-xs font-bold bg-white/15 hover:bg-white/25">מחיקה</button>
          <button onClick={() => setSelected(new Set())} className="mr-auto text-xs text-white/60 hover:text-white">ניקוי בחירה</button>
        </div>
      )}

      {/* Table */}
      {loading ? <div className="space-y-3">{[1, 2, 3].map(i => <SkeletonCard key={i} rows={4} />)}</div> : (
        <div className="ui-card overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-[#f4f6f2] text-[#63756b] text-xs">
              <tr>
                <th className="p-2.5 w-8"><input type="checkbox" aria-label="בחירת כל הנרשמים בתצוגה" checked={allSelected} onChange={toggleAll} /></th>
                <th className="p-2.5 text-right">שם</th>
                <th className="p-2.5 text-right">טלפון</th>
                <th className="p-2.5 text-right">מייל</th>
                {!eventId && <th className="p-2.5 text-right">אירוע</th>}
                <th className="p-2.5 text-right">סטטוס</th>
                <th className="p-2.5 text-right">מזמין</th>
                <th className="p-2.5 text-right">מקור</th>
                {eventFields.map(f => <th key={f.id} className="p-2.5 text-right whitespace-nowrap">{f.label}</th>)}
                <th className="p-2.5 text-right">נרשם</th>
                <th className="p-2.5 text-center">הגיע</th>
                <th className="p-2.5 text-right">ליד</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 && <tr><td colSpan={12 + eventFields.length} className="p-6 text-center text-[#94A3B8]">
                {rows.length ? <>אין נרשמים שמתאימים לסינון. <button className="underline" onClick={clearFilters}>ניקוי סינון</button></> : "אין עדיין נרשמים לאירועים"}
              </td></tr>}
              {filtered.map(a => {
                const st = statusOf(a)
                return (
                  <tr key={a.id} className={`border-t border-[#eef2ec] hover:bg-[#f7f9f5] ${selected.has(a.id) ? "bg-[#f1f6ee]" : ""}`}>
                    <td className="p-2.5"><input type="checkbox" aria-label={`בחירת ${a.name}`} checked={selected.has(a.id)} onChange={() => toggle(a.id)} /></td>
                    <td className="p-2.5">
                      <button type="button" className="font-semibold text-[#193d33] hover:underline text-right" onClick={() => openEdit(a)}>{a.name}</button>
                      {a.companion_of_name && <div className="text-[11px] text-[#63756b]">מלווה של {a.companion_of_name}</div>}
                    </td>
                    <td className="p-2.5 whitespace-nowrap" dir="ltr">{a.phone ? <a href={`tel:${a.phone}`} className="hover:underline">{a.phone}</a> : "—"}</td>
                    <td className="p-2.5 max-w-[180px] truncate" dir="ltr">{a.email || "—"}</td>
                    {!eventId && <td className="p-2.5"><button type="button" className="text-right hover:underline" onClick={() => setEventId(String(a.event_id))}>{a.event_name}</button></td>}
                    <td className="p-2.5"><span className={`px-2 py-0.5 rounded-full text-[11px] font-bold whitespace-nowrap ${STATUS_STYLE[st]}`}>{STATUS_LABEL[st]}</span></td>
                    <td className="p-2.5 whitespace-nowrap">{a.inviter_name || "—"}</td>
                    <td className="p-2.5 whitespace-nowrap">{SOURCE_LABEL[a.source] || a.source || "—"}{a.channel_name ? <div className="text-[11px] text-[#63756b]">{a.channel_name}</div> : null}</td>
                    {eventFields.map(f => <td key={f.id} className="p-2.5 max-w-[200px] truncate">{answerText(a.registration_answers?.[f.id]) || "—"}</td>)}
                    <td className="p-2.5 whitespace-nowrap text-[#63756b]">{fmtDate(a.created_at)}</td>
                    <td className="p-2.5 text-center"><input type="checkbox" aria-label={`הגעה של ${a.name}`} checked={!!a.checked_in} onChange={e => setArrived(a, e.target.checked)} /></td>
                    <td className="p-2.5 whitespace-nowrap">
                      {a.lead_id
                        ? <span className="text-[11px] font-bold text-[#28634e]">✓ הועבר{a.lead_owner ? ` · ${a.lead_owner}` : " · ללא רכז"}</span>
                        : canMove ? <button type="button" className="text-[11px] font-bold text-[#28634e] underline" onClick={() => openMove([a.id])}>העבר ללידים</button> : <span className="text-[#94A3B8]">—</span>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Edit registrant */}
      <Modal open={!!editing} onClose={() => { if (!busy) setEditing(null) }} title={editing?.name || "נרשם"} subtitle={editing ? `${editing.event_name} · נרשם ${fmtDate(editing.created_at)}` : ""}
        footer={editing && <div className="flex flex-wrap gap-2 w-full">
          <Button onClick={saveEdit} disabled={busy || !editForm.name.trim()}>{busy ? "שומר…" : "שמירה"}</Button>
          {editing.waitlisted && !editing.declined_at && <Button variant="secondary" onClick={() => promote(editing)}>אישור מרשימת המתנה</Button>}
          {canMove && !editing.lead_id && <Button variant="secondary" onClick={() => { const id = editing.id; setEditing(null); openMove([id]) }}>העברה ללידים</Button>}
          <Button variant="danger" className="mr-auto" onClick={() => removeOne(editing)}>מחיקה</Button>
        </div>}>
        {editing && <div className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <label className="text-xs text-[#63756b]">שם *<input className={InputClass} value={editForm.name} onChange={e => setEditForm(f => ({ ...f, name: e.target.value }))} /></label>
            <label className="text-xs text-[#63756b]">טלפון<input className={InputClass} dir="ltr" value={editForm.phone} onChange={e => setEditForm(f => ({ ...f, phone: e.target.value }))} /></label>
            <label className="text-xs text-[#63756b]">מייל<input className={InputClass} dir="ltr" value={editForm.email} onChange={e => setEditForm(f => ({ ...f, email: e.target.value }))} /></label>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={!!editing.checked_in} onChange={e => setArrived(editing, e.target.checked)} /> הגיע לאירוע</label>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm bg-[#f7f9f5] rounded-[10px] p-3">
            <dt className="text-[#63756b]">סטטוס</dt><dd>{STATUS_LABEL[statusOf(editing)]}</dd>
            <dt className="text-[#63756b]">מזמין</dt><dd>{editing.inviter_name || "—"}</dd>
            <dt className="text-[#63756b]">מקור</dt><dd>{SOURCE_LABEL[editing.source] || editing.source || "—"}{editing.channel_name ? ` · ${editing.channel_name}` : ""}</dd>
            {editing.companion_of_name && <><dt className="text-[#63756b]">מלווה של</dt><dd>{editing.companion_of_name}</dd></>}
            <dt className="text-[#63756b]">הסכמה לדיוור</dt><dd>{editing.marketing_opt_in ? "כן" : "לא"}</dd>
            <dt className="text-[#63756b]">ליד</dt><dd>{editing.lead_id ? `הועבר ${fmtDate(editing.lead_converted_at)} · ${editing.lead_owner || "ללא רכז"}${editing.lead_sf_status ? ` · סילפורס: ${editing.lead_sf_status}` : ""}` : "לא הועבר"}</dd>
            {fieldsOf(editing).map(f => <div key={f.id} className="contents"><dt className="text-[#63756b]">{f.label}</dt><dd>{answerText(editing.registration_answers?.[f.id]) || "—"}</dd></div>)}
          </dl>
        </div>}
      </Modal>

      {/* Add registrant */}
      <Modal open={adding} onClose={() => { if (!busy) setAdding(false) }} title="נרשם חדש"
        footer={<Button onClick={addOne} disabled={busy || !addForm.event_id || !addForm.name.trim()}>{busy ? "מוסיף…" : "הוספה"}</Button>}>
        <div className="space-y-2">
          <label className="text-xs text-[#63756b] block">אירוע *
            <select className={InputClass} value={addForm.event_id} onChange={e => setAddForm(f => ({ ...f, event_id: e.target.value }))}>
              <option value="">בחירת אירוע…</option>
              {events.map(e => <option key={e.id} value={String(e.id)}>{e.name}{e.date ? ` · ${fmtDate(e.date)}` : ""}</option>)}
            </select>
          </label>
          <label className="text-xs text-[#63756b] block">שם *<input className={InputClass} value={addForm.name} onChange={e => setAddForm(f => ({ ...f, name: e.target.value }))} /></label>
          <label className="text-xs text-[#63756b] block">טלפון<input className={InputClass} dir="ltr" value={addForm.phone} onChange={e => setAddForm(f => ({ ...f, phone: e.target.value }))} /></label>
          <label className="text-xs text-[#63756b] block">מייל<input className={InputClass} dir="ltr" value={addForm.email} onChange={e => setAddForm(f => ({ ...f, email: e.target.value }))} /></label>
        </div>
      </Modal>

      {/* Move to leads */}
      <Modal open={moveIds !== null} onClose={() => { if (!moving) setMoveIds(null) }} title="העברה ללידים"
        subtitle="הלידים נכנסים לסילפורס כמו כל ליד, והסטטוס חוזר למערכת"
        footer={moveProgress && !moving
          ? <Button onClick={() => setMoveIds(null)}>סגירה</Button>
          : <Button onClick={runMove} disabled={moving || !moveEligible.length}>{moving ? `מעביר… ${moveProgress?.done}/${moveProgress?.total}` : `העברת ${moveEligible.length} ללידים`}</Button>}>
        <div className="space-y-3 text-sm">
          <p>
            {moveEligible.length} {moveEligible.length === 1 ? "נרשם יועבר" : "נרשמים יועברו"} ללידים.
            {moveList.length - moveEligible.length > 0 && <span className="text-[#63756b]"> {moveList.length - moveEligible.length} ידלגו (כבר הועברו או בלי טלפון).</span>}
          </p>
          <label className="block text-xs text-[#63756b]">שיוך לרכז
            <select className={InputClass} value={moveCoord} disabled={!!moveProgress} onChange={e => setMoveCoord(e.target.value)}>
              <option value="">ללא רכז (נספר ביעד הכללי של החודש)</option>
              {coordinators.map(c => <option key={c.id} value={String(c.id)}>{c.name}{c.area ? ` · ${c.area}` : ""}</option>)}
            </select>
          </label>
          {moveNoConsent > 0 && !moveProgress && <div className="rounded-[9px] bg-[#FFFBEB] text-[#92400E] p-2.5 text-xs">
            ⚠️ {moveNoConsent} מתוכם לא סימנו הסכמה לדיוור בטופס ההרשמה. כדאי לוודא שיש בסיס לפנות אליהם כליד.
          </div>}
          {moveProgress && <div>
            <div className="h-2 rounded-full bg-[#eef2ec] overflow-hidden"><div className="h-full bg-[#28634e] transition-all" style={{ width: `${Math.round(moveProgress.done / Math.max(1, moveProgress.total) * 100)}%` }} /></div>
            <p className="text-xs text-[#63756b] mt-1.5" role="status">הועברו {moveProgress.ok}{moveProgress.skipped ? ` · דולגו ${moveProgress.skipped}` : ""}{moveProgress.failed ? ` · נכשלו ${moveProgress.failed}` : ""} · {moveProgress.done}/{moveProgress.total}</p>
            {moving && <p className="text-xs text-[#63756b]">כל ליד נשלח לסילפורס — אל תסגרו את הדף עד הסוף.</p>}
          </div>}
        </div>
      </Modal>
    </div>
  )
}
