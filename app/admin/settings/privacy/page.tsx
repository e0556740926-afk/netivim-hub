"use client"
// Privacy & consent — organisation details for the policy, catch-up
// confirmations for registrants, per-person export / opt-out / erasure,
// the requests log, the conference board access code and retention.
import { useCallback, useEffect, useRef, useState } from "react"
import WorkspaceHeader from "@/components/ui/WorkspaceHeader"
import Button from "@/components/ui/Button"
import { uiMutation, uiRequest } from "@/lib/ui-request"
import { useToast } from "@/components/ui/Toast"
import "./privacy-admin.css"

const KIND: Record<string, string> = { access: "עיון במידע", correct: "תיקון", delete: "מחיקה", unsubscribe: "הסרה מדיוור", other: "אחר" }
const STATUS: Record<string, string> = { new: "חדשה", in_progress: "בטיפול", done: "טופלה", rejected: "נדחתה" }
const CH: Record<string, string> = { whatsapp: "וואטסאפ", sms: "SMS", email: "מייל" }
const fmt = (v: unknown) => v ? new Date(String(v)).toLocaleDateString("he-IL") : "—"

export default function PrivacyAdmin() {
  const [d, setD] = useState<any>(null), [err, setErr] = useState("")
  const load = useCallback(async () => { try { setD(await uiRequest("/api/admin/privacy")); setErr("") } catch (e) { setErr(e instanceof Error ? e.message : "הטעינה נכשלה") } }, [])
  useEffect(() => { load() }, [load])
  if (err) return <div className="ui-page"><p className="ui-error" role="alert">{err}</p></div>
  if (!d) return <div className="ui-page"><p role="status" className="ui-note">טוען…</p></div>
  const s = d.stats
  return <div className="ui-page fade-up pa">
    <WorkspaceHeader title="פרטיות והסכמות" parent={{ label: "הגדרות", href: "/admin/settings" }}
      description="מדיניות הפרטיות, הסכמות לדיוור, אישורי הרשמה לנרשמים, בקשות עיון ומחיקה, ושמירת מידע"
      actions={<a className="ui-btn" href="/privacy" target="_blank" rel="noopener">עמוד המדיניות ↗</a>} />

    <div className="pa-stats">
      <div className="ui-card pa-stat"><b>{(s.consents.whatsapp || 0)}</b><span>הסכימו לדיוור בוואטסאפ</span></div>
      <div className="ui-card pa-stat"><b>{(s.consents.email || 0)}</b><span>הסכימו לדיוור במייל</span></div>
      <div className="ui-card pa-stat"><b>{s.suppressions}</b><span>ביקשו הסרה / חסומים</span></div>
      <div className={`ui-card pa-stat${s.requests_late ? " pa-warn" : ""}`}><b>{s.requests_open}</b><span>בקשות פרטיות פתוחות{s.requests_late ? ` · ${s.requests_late} קרובות למועד` : ""}</span></div>
    </div>

    <Org config={d.config} onSaved={load} />
    <Confirmations events={d.events} onDone={load} />
    <Person onDone={load} />
    <Requests onChanged={load} />
    <Boards boards={d.boards} onDone={load} />
    <Retention retention={d.retention} enabled={!!d.config.retention_enabled} onSaved={load} />
  </div>
}

function Section({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return <section className="ui-card ui-card-pad pa-sec"><h2>{title}</h2>{sub && <p className="ui-note">{sub}</p>}{children}</section>
}

// ── organisation details ────────────────────────────────────────────
function Org({ config, onSaved }: { config: any; onSaved: () => void }) {
  const { success, error } = useToast()
  const [v, setV] = useState(config), [busy, setBusy] = useState(false)
  useEffect(() => setV(config), [config])
  const f = (k: string, label: string, hint?: string, ltr = false) => <label className="ui-field">{label}
    <input className="ui-input" dir={ltr ? "ltr" : undefined} value={v[k] || ""} onChange={e => setV({ ...v, [k]: e.target.value })} />{hint && <small className="ui-note">{hint}</small>}</label>
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true)
    try { const { retention_enabled, ...rest } = v; await uiMutation("/api/admin/privacy", "PATCH", rest); success("הפרטים נשמרו"); onSaved() }
    catch (x) { error(x instanceof Error ? x.message : "השמירה נכשלה") } finally { setBusy(false) }
  }
  const missing = !config.org_name || !config.org_reg || !config.privacy_email
  return <Section title="פרטי בעל המאגר" sub="מופיעים בעמוד המדיניות ובהודעת הפרטיות שבכל טופס.">
    {missing && <p className="pa-alert">חסרים פרטים: {[!config.org_name && "שם העמותה", !config.org_reg && "מספר ע״ר", !config.privacy_email && "מייל לפרטיות"].filter(Boolean).join(", ")}. עד שימולאו, הטפסים מציגים ״נתיבים — מרכז הכוון״ בלי מספר ע״ר ובלי מייל.</p>}
    <form onSubmit={save} className="pa-grid">
      {f("org_name", "שם העמותה", "כפי שרשום ברשם העמותות")}
      {f("org_reg", "מספר ע״ר", undefined, true)}
      {f("org_address", "כתובת")}
      {f("privacy_email", "מייל לבקשות פרטיות", "למשל privacy@netivimportal.org (דורש דומיין מאומת)", true)}
      {f("privacy_contact", "האחראי/ת על פרטיות")}
      <div className="pa-row2">{f("policy_version", "גרסת מדיניות", undefined, true)}{f("policy_date", "תאריך עדכון", undefined, true)}</div>
      <div className="pa-full"><Button type="submit" disabled={busy}>{busy ? "שומר…" : "שמירה"}</Button>
        <small className="ui-note"> שינוי מהותי במדיניות — עדכנו את הגרסה. כל הסכמה נשמרת עם הגרסה שהייתה בתוקף.</small></div>
    </form>
  </Section>
}

// ── catch-up confirmations ──────────────────────────────────────────
function Confirmations({ events, onDone }: { events: any[]; onDone: () => void }) {
  const { error } = useToast()
  const [list, setList] = useState<any[] | null>(null), [inHours, setInHours] = useState(true)
  const [running, setRunning] = useState(false), [sent, setSent] = useState<Record<number, boolean>>({}), [next, setNext] = useState(0)
  const stop = useRef(false)
  async function open() { try { const r = await uiRequest("/api/admin/privacy/catchup"); setList(r.pending); setInHours(r.in_hours); setSent({}) } catch (x) { error(x instanceof Error ? x.message : "הטעינה נכשלה") } }
  async function run() {
    if (!list?.length || running) return
    if (!confirm(`לשלוח אישור הרשמה ל-${list.length} נרשמים, אחד כל 20–40 שניות? הנוסח מוצג למטה. לא מצורפת שום הזמנה אחרת.`)) return
    setRunning(true); stop.current = false
    for (let i = 0; i < list.length && !stop.current; i++) {
      const a = list[i]
      for (let tries = 0; tries < 3; tries++) {
        try { const r = await uiMutation<{ ok: boolean }>("/api/admin/privacy/catchup", "POST", { attendee_id: a.id }); setSent(m => ({ ...m, [a.id]: r.ok })); break }
        catch (x) { const m = x instanceof Error ? x.message : ""; if (!m.includes("ממתינים")) { error(m || "השליחה נכשלה"); stop.current = true; break } await new Promise(r => setTimeout(r, 6000)) }
      }
      if (i < list.length - 1 && !stop.current) {
        const gap = 20000 + Math.floor(Math.random() * 20000)
        for (let t = gap; t > 0 && !stop.current; t -= 1000) { setNext(Math.ceil(t / 1000)); await new Promise(r => setTimeout(r, 1000)) }
      }
    }
    setNext(0); setRunning(false); onDone()
  }
  const missing = events.reduce((n, e) => n + Math.max(0, e.registrants - e.confirmed), 0)
  return <Section title="אישורי הרשמה לנרשמים" sub="כל נרשם לכל אירוע מקבל מהבוט אישור הרשמה עם שורת פרטיות ו״הסר״. זו הודעת שירות על אירוע שנרשם אליו, ולכן לא צריך לה הסכמה לדיוור.">
    <table className="pa-table"><thead><tr><th>אירוע</th><th>תאריך</th><th>נרשמים</th><th>קיבלו אישור</th><th>הסכימו לדיוור</th></tr></thead>
      <tbody>{events.map(e => <tr key={e.id}><td>{e.name}</td><td>{fmt(e.date)}</td><td>{e.registrants}</td><td className={e.confirmed < e.registrants ? "pa-miss" : ""}>{e.confirmed}</td><td>{e.opted_in}</td></tr>)}
        {!events.length && <tr><td colSpan={5} className="ui-note">אין אירועים קרובים עם נרשמים</td></tr>}</tbody></table>
    {missing > 0 && !list && <Button variant="secondary" onClick={open}>{missing} נרשמים לא קיבלו אישור — לבדיקה ושליחה</Button>}
    {list && <div className="pa-catch">
      {!list.length ? <p className="ui-note">אין נרשמים שממתינים לאישור.</p> : <>
        <p><b>{list.length} נרשמים</b> ימתינו לאישור. כך תיראה ההודעה (לדוגמה, ל{list[0].name}):</p>
        <pre className="pa-preview">{list[0].text}</pre>
        <ul className="pa-people">{list.map(a => <li key={a.id}><span>{a.name} · {a.event_name}</span><span dir="ltr">{a.phone}</span><span>{sent[a.id] === undefined ? "" : sent[a.id] ? "✓ נשלח" : "✗ נכשל"}</span></li>)}</ul>
        {!inHours && <p className="pa-alert">שליחה מרוכזת רק בין 10:00 ל-20:00.</p>}
        {running ? <div className="pa-full"><Button variant="secondary" onClick={() => { stop.current = true }}>עצירה</Button> <span className="ui-note">{next ? `ההודעה הבאה בעוד ${next} שניות` : "שולח…"}</span></div>
          : <Button onClick={run} disabled={!inHours}>שליחה ל-{list.length} נרשמים</Button>}
      </>}
    </div>}
  </Section>
}

// ── one person ──────────────────────────────────────────────────────
function Person({ onDone }: { onDone: () => void }) {
  const { success, error } = useToast()
  const [phone, setPhone] = useState(""), [email, setEmail] = useState(""), [busy, setBusy] = useState(""), [confirmText, setConfirmText] = useState(""), [result, setResult] = useState<any>(null)
  async function act(action: "export" | "stop" | "erase") {
    if (!phone.trim() && !email.trim()) { error("יש להזין טלפון או מייל"); return }
    setBusy(action); setResult(null)
    try {
      const r = await uiMutation("/api/admin/privacy/person", "POST", { action, phone, email, confirm: confirmText })
      if (action === "export") {
        const blob = new Blob([JSON.stringify(r.data, null, 2)], { type: "application/json" })
        const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `privacy-export-${(phone || email).replace(/[^\w@.-]/g, "")}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000)
        const total = Object.values(r.data).filter(Array.isArray).reduce((n: number, x: any) => n + x.length, 0)
        success(`הקובץ הורד · ${total} רשומות`)
      } else if (action === "stop") success("הוסר מכל הדיוורים וההודעות")
      else { setResult(r); setConfirmText(""); success("הפרטים נמחקו") }
      onDone()
    } catch (x) { error(x instanceof Error ? x.message : "הפעולה נכשלה") } finally { setBusy("") }
  }
  return <Section title="אדם אחד — עיון, הסרה ומחיקה" sub="לפי טלפון ו/או מייל: נרשמים, לידים, אנשי קשר, מוזמני הוועידה, נמעני דיוור, הסכמות, הודעות ושיחות בוט.">
    <div className="pa-grid">
      <label className="ui-field">טלפון<input className="ui-input" dir="ltr" value={phone} onChange={e => setPhone(e.target.value)} placeholder="050-0000000" /></label>
      <label className="ui-field">מייל<input className="ui-input" dir="ltr" value={email} onChange={e => setEmail(e.target.value)} placeholder="name@example.com" /></label>
    </div>
    <div className="pa-actions">
      <Button variant="secondary" disabled={!!busy} onClick={() => act("export")}>{busy === "export" ? "מכין…" : "ייצוא כל המידע (JSON)"}</Button>
      <Button variant="secondary" disabled={!!busy} onClick={() => act("stop")}>{busy === "stop" ? "מסיר…" : "הסרה מכל הדיוורים"}</Button>
    </div>
    <details className="pa-danger"><summary>מחיקת האדם מהמערכת</summary>
      <p>הפרטים האישיים יימחקו בכל מקום (שם, טלפון, מייל, תשובות, שיחות בוט). שורות האירוע נשארות כמספר בסטטיסטיקה, ונשמר רק סימון מוצפן שמונע שליחה חוזרת. <b>לא ניתן לבטל.</b> ליד שכבר עבר לסילפורס צריך למחוק גם שם.</p>
      <label className="ui-field">להקליד <b>מחיקה</b> לאישור<input className="ui-input" value={confirmText} onChange={e => setConfirmText(e.target.value)} /></label>
      <Button variant="danger" disabled={!!busy || confirmText !== "מחיקה"} onClick={() => act("erase")}>{busy === "erase" ? "מוחק…" : "מחיקה"}</Button>
    </details>
    {result && <div className="pa-catch"><b>נמחק:</b> {Object.entries(result.counts).filter(([, n]) => Number(n) > 0).map(([k, n]) => `${k}: ${n}`).join(" · ") || "לא נמצא מידע"}
      {result.salesforce_ids?.length > 0 && <p className="pa-alert">יש למחוק גם בסילפורס: {result.salesforce_ids.join(", ")}</p>}</div>}
  </Section>
}

// ── requests log ────────────────────────────────────────────────────
function Requests({ onChanged }: { onChanged: () => void }) {
  const { error } = useToast()
  const [rows, setRows] = useState<any[] | null>(null), [adding, setAdding] = useState(false)
  const [n, setN] = useState({ name: "", phone: "", email: "", kind: "access", notes: "" })
  const load = useCallback(async () => { try { setRows((await uiRequest("/api/admin/privacy/requests")).requests) } catch (x) { error(x instanceof Error ? x.message : "הטעינה נכשלה") } }, [error])
  useEffect(() => { load() }, [load])
  async function add(e: React.FormEvent) {
    e.preventDefault()
    try { await uiMutation("/api/admin/privacy/requests", "POST", n); setN({ name: "", phone: "", email: "", kind: "access", notes: "" }); setAdding(false); load(); onChanged() }
    catch (x) { error(x instanceof Error ? x.message : "השמירה נכשלה") }
  }
  async function setStatus(id: number, status: string) {
    try { await uiMutation("/api/admin/privacy/requests", "PATCH", { id, status }); load(); onChanged() } catch (x) { error(x instanceof Error ? x.message : "העדכון נכשל") }
  }
  return <Section title="בקשות עיון, תיקון ומחיקה" sub="כל בקשה נרשמת כאן. מענה תוך 30 יום מקבלתה.">
    {!adding ? <Button variant="secondary" onClick={() => setAdding(true)}>+ בקשה חדשה</Button> : <form onSubmit={add} className="pa-grid">
      <label className="ui-field">שם הפונה<input className="ui-input" value={n.name} onChange={e => setN({ ...n, name: e.target.value })} /></label>
      <label className="ui-field">סוג<select className="ui-input" value={n.kind} onChange={e => setN({ ...n, kind: e.target.value })}>{Object.entries(KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
      <label className="ui-field">טלפון<input className="ui-input" dir="ltr" value={n.phone} onChange={e => setN({ ...n, phone: e.target.value })} /></label>
      <label className="ui-field">מייל<input className="ui-input" dir="ltr" value={n.email} onChange={e => setN({ ...n, email: e.target.value })} /></label>
      <label className="ui-field pa-full">פרטים<textarea className="ui-input" rows={2} value={n.notes} onChange={e => setN({ ...n, notes: e.target.value })} /></label>
      <div className="pa-full pa-actions"><Button type="submit">שמירה</Button><Button variant="secondary" onClick={() => setAdding(false)}>ביטול</Button></div>
    </form>}
    {rows && <table className="pa-table"><thead><tr><th>התקבלה</th><th>פונה</th><th>סוג</th><th>מועד מענה</th><th>סטטוס</th></tr></thead><tbody>
      {rows.map(r => { const open = ["new", "in_progress"].includes(r.status), late = open && new Date(r.due_at).getTime() - Date.now() < 9 * 86400_000
        return <tr key={r.id}><td>{fmt(r.received_at)}</td><td>{r.name || "—"}<div className="ui-note" dir="ltr">{[r.phone, r.email].filter(Boolean).join(" · ")}</div>{r.notes && <div className="ui-note">{r.notes}</div>}</td>
          <td>{KIND[r.kind]}</td><td className={late ? "pa-miss" : ""}>{open ? fmt(r.due_at) : `נסגרה ${fmt(r.closed_at)}`}</td>
          <td><select className="ui-input pa-sel" value={r.status} onChange={e => setStatus(r.id, e.target.value)}>{Object.entries(STATUS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td></tr> })}
      {!rows.length && <tr><td colSpan={5} className="ui-note">אין בקשות</td></tr>}
    </tbody></table>}
  </Section>
}

// ── conference board access ─────────────────────────────────────────
function Boards({ boards, onDone }: { boards: any[]; onDone: () => void }) {
  const { error } = useToast()
  const [shown, setShown] = useState<Record<number, any>>({}), [exp, setExp] = useState<Record<number, string>>({}), [rotate, setRotate] = useState<Record<number, boolean>>({})
  async function newCode(b: any) {
    const until = exp[b.event_id] || (b.date ? new Date(new Date(b.date).getTime() + 2 * 86400_000).toISOString().slice(0, 10) : "")
    try {
      const r = await uiMutation("/api/admin/privacy/board", "POST", { event_id: b.event_id, expires_at: until ? `${until}T23:59:00+02:00` : null, rotate_link: !!rotate[b.event_id] })
      setShown(s => ({ ...s, [b.event_id]: r })); onDone()
    } catch (x) { error(x instanceof Error ? x.message : "הפעולה נכשלה") }
  }
  if (!boards.length) return null
  return <Section title="לוח מוזמני הוועידה" sub="הלוח מכיל שמות וטלפונים. נפתח רק עם קוד גישה, ופג תוקף אחרי האירוע.">
    {boards.map(b => <div key={b.event_id} className="pa-board">
      <div><b>{b.name}</b> · {fmt(b.date)}<div className="ui-note">{b.has_code ? `קוד הוגדר ${fmt(b.code_set_at)}` : "⚠ פתוח לכל מי שמחזיק בקישור — אין קוד"}{b.expires_at ? ` · בתוקף עד ${fmt(b.expires_at)}` : ""}</div></div>
      <label className="ui-field">בתוקף עד<input className="ui-input" type="date" value={exp[b.event_id] ?? (b.expires_at ? String(b.expires_at).slice(0, 10) : b.date ? new Date(new Date(b.date).getTime() + 2 * 86400_000).toISOString().slice(0, 10) : "")} onChange={e => setExp(x => ({ ...x, [b.event_id]: e.target.value }))} /></label>
      <label className="pa-check"><input type="checkbox" checked={!!rotate[b.event_id]} onChange={e => setRotate(x => ({ ...x, [b.event_id]: e.target.checked }))} />גם קישור חדש (הישן יפסיק לעבוד)</label>
      <Button onClick={() => newCode(b)}>{b.has_code ? "קוד חדש" : "הגדרת קוד"}</Button>
      {shown[b.event_id] && <div className="pa-code"><span>קוד הגישה: <b dir="ltr">{shown[b.event_id].code}</b></span><span dir="ltr">{shown[b.event_id].link}</span><small>הקוד מוצג פעם אחת. שלחו אותו לצוות בנפרד מהקישור.</small></div>}
    </div>)}
  </Section>
}

// ── retention ───────────────────────────────────────────────────────
function Retention({ retention, enabled, onSaved }: { retention: any; enabled: boolean; onSaved: () => void }) {
  const { error } = useToast()
  async function toggle(v: boolean) {
    if (v && !confirm("להפעיל מחיקה שבועית אוטומטית לפי תקופות השמירה? מחיקה אינה הפיכה.")) return
    try { await uiMutation("/api/admin/privacy", "PATCH", { retention_enabled: v }); onSaved() } catch (x) { error(x instanceof Error ? x.message : "השמירה נכשלה") }
  }
  const would = retention?.would || {}
  return <Section title="תקופות שמירה ומחיקה אוטומטית" sub="פעם בשבוע (ראשון בלילה) המערכת מוחקת פרטים שעברה תקופת השמירה שלהם. הנרשם נשאר כמספר בסטטיסטיקה של האירוע.">
    <table className="pa-table"><thead><tr><th>כלל</th><th>יחול עכשיו על</th></tr></thead>
      <tbody>{(retention?.rules || []).map((r: any) => <tr key={r.key}><td>{r.label}</td><td>{would[r.key] ?? "—"}</td></tr>)}</tbody></table>
    <label className="pa-check pa-big"><input type="checkbox" checked={enabled} onChange={e => toggle(e.target.checked)} /><span><b>מחיקה שבועית אוטומטית {enabled ? "פעילה" : "כבויה"}</b><small className="ui-note"> כל עוד כבויה, הפונקציה רק רושמת ביומן מה הייתה מוחקת.</small></span></label>
    <p className="ui-note">מי שהסכים לדיוור נשמר עד שביטל. רשומות הסכמה והסרה נשמרות 7 שנים, כראיה.</p>
  </Section>
}
