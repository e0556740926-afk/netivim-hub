import { NextRequest, NextResponse } from "next/server"
import sql from "@/lib/db"
import { getPrivacyConfig, setPrivacyConfig } from "@/lib/privacy"
import { adminOnly, fail, privacyAudit } from "@/lib/privacy-admin"
import { RETENTION_RULES, retentionDryRun } from "@/lib/retention"

/** Settings + an overview of consents, opt-outs, open requests and event confirmations. */
export async function GET(req: NextRequest) {
  const me = await adminOnly(req); if (me instanceof NextResponse) return me
  const config = await getPrivacyConfig()
  const q = (p: Promise<any>) => p.catch(() => [])
  const [consents, suppressions, requests, boards, confirmations] = await Promise.all([
    q(sql`SELECT channel, count(*)::int AS n FROM (SELECT DISTINCT ON (recipient_id, channel) channel, status FROM msg_consents WHERE topic = 'marketing' ORDER BY recipient_id, channel, created_at DESC, id DESC) x WHERE status = 'granted' GROUP BY channel`),
    q(sql`SELECT count(DISTINCT value_norm)::int AS n FROM msg_suppressions`),
    q(sql`SELECT count(*) FILTER (WHERE status IN ('new','in_progress'))::int AS open, count(*) FILTER (WHERE status IN ('new','in_progress') AND received_at < now() - interval '21 days')::int AS late FROM privacy_requests`),
    q(sql`SELECT b.event_id, e.name, e.date, b.access_code_hash IS NOT NULL AS has_code, b.code_set_at, b.expires_at FROM veida_boards b JOIN events e ON e.id = b.event_id ORDER BY e.date DESC NULLS LAST`),
    q(sql`SELECT e.id, e.name, e.date,
        count(a.id) FILTER (WHERE a.companion_of IS NULL AND a.declined_at IS NULL AND a.anonymized_at IS NULL)::int AS registrants,
        count(a.id) FILTER (WHERE a.companion_of IS NULL AND a.declined_at IS NULL AND a.anonymized_at IS NULL AND EXISTS (SELECT 1 FROM event_messages m WHERE m.attendee_id = a.id AND m.kind = 'confirmation' AND m.ok))::int AS confirmed,
        count(a.id) FILTER (WHERE a.marketing_opt_in)::int AS opted_in
      FROM events e JOIN event_attendees a ON a.event_id = e.id
      WHERE e.status NOT IN ('cancelled') AND (e.date IS NULL OR e.date >= CURRENT_DATE)
      GROUP BY e.id ORDER BY e.date NULLS LAST`),
  ])
  return NextResponse.json({
    config,
    stats: {
      consents: Object.fromEntries((consents as any[]).map(r => [r.channel, r.n])),
      suppressions: (suppressions as any[])[0]?.n ?? 0,
      requests_open: (requests as any[])[0]?.open ?? 0,
      requests_late: (requests as any[])[0]?.late ?? 0,
    },
    boards, events: confirmations,
    retention: { rules: RETENTION_RULES, would: await retentionDryRun(sql as any).catch(() => null) },
  })
}

/** Organisation details for the policy and the form notices; retention on/off. */
export async function PATCH(req: NextRequest) {
  const me = await adminOnly(req); if (me instanceof NextResponse) return me
  const d = await req.json().catch(() => null)
  if (!d || typeof d !== "object") return fail("בקשה לא תקינה")
  if (d.privacy_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(d.privacy_email).trim())) return fail("כתובת המייל אינה תקינה")
  await setPrivacyConfig(d)
  await privacyAudit(me, `הגדרות עודכנו (${Object.keys(d).join(", ")})`)
  return NextResponse.json({ config: await getPrivacyConfig() })
}
