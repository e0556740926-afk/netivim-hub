"use client"
import { useEffect, useState } from "react"
import PublicShell from "@/components/ui/PublicShell"
import Button from "@/components/ui/Button"

/**
 * OAuth consent screen for the Claude (MCP) connector.
 * Not logged in → sent to /login and brought back here afterwards.
 * Logged in → shows who is asking and on whose behalf, then approve/deny.
 */

const ROLE_LABEL: Record<string, string> = {
  admin: "מנהל מערכת", ceo: "מנכ״ל", rav: "רב", recruitment_manager: "מנהל גיוס", advisor: "יועץ",
  field_manager: "מנהל שטח", coordinator: "רכז", secretary: "מזכירות", viewer: "צופה",
}

type Info = { user: { name: string; email: string; role: string }; client: { name: string; redirect_host: string } }

export default function AuthorizePage() {
  const [params, setParams] = useState<URLSearchParams | null>(null)
  const [info, setInfo] = useState<Info | null>(null)
  const [err, setErr] = useState("")
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search)
    setParams(sp)
    if (sp.get("response_type") !== "code" || !sp.get("client_id") || !sp.get("redirect_uri") || !sp.get("code_challenge")) {
      setErr("הבקשה אינה תקינה (חסרים פרמטרים). נסו להתחבר מחדש מתוך Claude.")
      return
    }
    const q = new URLSearchParams({ client_id: sp.get("client_id")!, redirect_uri: sp.get("redirect_uri")! })
    fetch("/api/oauth/approve?" + q.toString(), { cache: "no-store" })
      .then(async r => {
        if (r.status === 401) {
          const next = window.location.pathname + window.location.search
          window.location.replace("/login?next=" + encodeURIComponent(next))
          return
        }
        const j = await r.json()
        if (!r.ok) { setErr(j.error || "שגיאה בטעינת הבקשה"); return }
        setInfo(j)
      })
      .catch(() => setErr("לא ניתן לטעון את הבקשה. בדקו את החיבור ונסו שוב."))
  }, [])

  async function decide(decision: "approve" | "deny") {
    if (!params || busy) return
    setBusy(true); setErr("")
    try {
      const r = await fetch("/api/oauth/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          client_id: params.get("client_id"),
          redirect_uri: params.get("redirect_uri"),
          state: params.get("state"),
          code_challenge: params.get("code_challenge"),
          code_challenge_method: params.get("code_challenge_method") || "S256",
          scope: params.get("scope"),
          resource: params.get("resource"),
        }),
      })
      const j = await r.json()
      if (!r.ok || !j.redirect) { setErr(j.error || "האישור נכשל"); setBusy(false); return }
      window.location.href = j.redirect
    } catch {
      setErr("האישור נכשל. נסו שוב."); setBusy(false)
    }
  }

  return (
    <PublicShell eyebrow="מערכת ניהול השטח של נתיבים" title={"חיבור Claude\nלמערכת"} description="Claude יוכל לקרוא ולעדכן נתונים במערכת בשמכם — בדיוק לפי ההרשאות שיש לכם כאן, לא יותר.">
      <span className="ui-eyebrow">בקשת גישה</span>
      <h2>אישור חיבור</h2>
      {err && <p className="ui-error" role="alert">{err}</p>}
      {!err && !info && <p className="ui-note">טוען…</p>}
      {info && <>
        <p className="ui-note mb-4">
          <b>{info.client.name}</b> מבקש גישה למערכת נתיבים שטח בשם{" "}
          <b>{info.user.name}</b> ({ROLE_LABEL[info.user.role] || info.user.role}).
        </p>
        <ul className="ui-note mb-4" style={{ listStyle: "disc", paddingInlineStart: "1.25rem", lineHeight: 1.9 }}>
          <li>קריאת משימות, אנשי קשר, אירועים, לידים ודוחות שמותר לכם לראות</li>
          <li>יצירה ועדכון של רשומות — בכפוף להרשאות שלכם במערכת</li>
          <li>כל פעולה נרשמת ביומן הפעילות על שמכם</li>
        </ul>
        <p className="ui-note mb-6">לאחר האישור תועברו ל־<span dir="ltr"><b>{info.client.redirect_host}</b></span>. אשרו רק אם התחלתם את החיבור בעצמכם.</p>
        <div style={{ display: "grid", gap: "0.75rem" }}>
          <Button fullWidth size="lg" onClick={() => decide("approve")} disabled={busy}>{busy ? "מאשר…" : "אישור וחיבור"}</Button>
          <Button variant="secondary" fullWidth onClick={() => decide("deny")} disabled={busy}>ביטול</Button>
        </div>
      </>}
    </PublicShell>
  )
}
