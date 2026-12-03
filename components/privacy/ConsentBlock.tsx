"use client"
// Notice + optional marketing box (+ age question) for public forms. The
// marketing box is never pre-ticked and never required: the form submits
// without it. Under 18 the box disappears — event service messages only.
import { useEffect, useState } from "react"
import { AGE_BANDS, CONSENT_TEXTS, POLICY_PATH, noticeText, type AgeBand, type PrivacyPublic } from "@/lib/privacy-texts"
import "./consent.css"

export type ConsentValue = { marketing: boolean; age_band: AgeBand | null }
export const EMPTY_CONSENT: ConsentValue = { marketing: false, age_band: null }

export default function ConsentBlock({ privacy, kind = "notice", value, onChange, askAge = false, className = "" }: {
  privacy: Partial<PrivacyPublic> | null | undefined
  kind?: "notice" | "lead_notice"
  value: ConsentValue
  onChange: (v: ConsentValue) => void
  askAge?: boolean
  className?: string
}) {
  const minor = value.age_band === "minor"
  return <div className={`pc ${className}`}>
    {askAge && <fieldset className="pc-fieldset pc-age">
      <legend>גיל הנרשם/ת</legend>
      {(Object.keys(AGE_BANDS) as AgeBand[]).map(k => <label key={k}>
        <input type="radio" name="pc-age" checked={value.age_band === k} required onChange={() => onChange({ marketing: k === "minor" ? false : value.marketing, age_band: k })} />
        {AGE_BANDS[k]}
      </label>)}
    </fieldset>}
    {minor
      ? <p className="pc-minor">מתחת לגיל 18 נשלח רק הודעות על האירוע הזה (אישור, תזכורת ופרטי הגעה).</p>
      : <label className="pc-check">
        <input type="checkbox" checked={value.marketing} onChange={e => onChange({ ...value, marketing: e.target.checked })} />
        <span>{CONSENT_TEXTS.marketing.text} <small>(רשות)</small></span>
      </label>}
    <p className="pc-notice">{noticeText(kind, privacy)} <a href={POLICY_PATH} target="_blank" rel="noopener">מדיניות הפרטיות המלאה</a></p>
  </div>
}

/** Companion declaration — required only when a companion is added. */
export function CompanionAck({ checked, onChange, invalid }: { checked: boolean; onChange: (v: boolean) => void; invalid?: boolean }) {
  return <label className="pc-check" style={invalid ? { color: "#b42318" } : undefined}>
    <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
    <span>{CONSENT_TEXTS.companion.text}</span>
  </label>
}

/** Organisation details for forms whose own API doesn't return them. */
export function usePublicPrivacy() {
  const [p, setP] = useState<PrivacyPublic | null>(null)
  useEffect(() => { let live = true; fetch("/api/privacy/public").then(r => r.json()).then(d => { if (live) setP(d?.privacy || null) }).catch(() => {}); return () => { live = false } }, [])
  return p
}
