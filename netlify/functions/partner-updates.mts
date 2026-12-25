import type { Config } from "@netlify/functions";
import { neon } from "@neondatabase/serverless";
import { waNotify, waConfigured } from "../../lib/wa-transport";
import { stageOf, STAGE_LABEL } from "../../lib/whatsapp-bot/partner-stage";

/**
 * שותפי נתיבים: once a day (after the Salesforce status sync of 17:00), every
 * partner hears about the young men they referred whose stage changed —
 * general steps only (received / in advising / referred / placed / paused).
 * The stage last sent is kept in partner_referrals.notified_stage, so each
 * change is sent once. Never on Shabbat. Best-effort: one failure doesn't stop the rest.
 *
 * Self-contained on purpose (relative imports only): Netlify functions build
 * in a separate esbuild context.
 */

const sql = neon(process.env.DATABASE_URL!);
const GAP_MS = 700;
const MAX_PER_RUN = 300;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export default async () => {
  if (process.env.WHATSAPP_BOT_ENABLED !== "true" || !waConfigured()) return new Response("off");
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", weekday: "short" }).format(new Date());
  if (day === "Sat") return new Response("shabbat");
  const [ready] = await sql`SELECT to_regclass('partner_referrals') IS NOT NULL AS ok`;
  if (!ready?.ok) return new Response("no table");

  const rows = await sql`SELECT r.id, r.name, r.status, r.notified_stage, l.sf_status, c.phone
    FROM partner_referrals r
    JOIN leads l ON l.id = r.lead_id AND l.deleted_at IS NULL
    JOIN contacts c ON c.id = r.partner_contact_id AND c.deleted_at IS NULL
    WHERE r.status = 'approved' AND COALESCE(c.phone, '') <> ''
    ORDER BY r.id LIMIT 2000`;

  let sent = 0, failed = 0;
  for (const r of rows as any[]) {
    if (sent + failed >= MAX_PER_RUN) break;
    const stage = stageOf(r.status, r.sf_status);
    if (stage === r.notified_stage) continue;
    // Opted out of messages ("הסר") — remember the stage, send nothing.
    const [stop] = await sql`SELECT 1 AS x FROM msg_suppressions WHERE channel IN ('whatsapp', 'all') AND right(regexp_replace(COALESCE(value_norm,''), '\\D', '', 'g'), 9) = ${String(r.phone).replace(/\D/g, "").slice(-9)} LIMIT 1`.catch(() => [] as any[]);
    if (!stop) {
      const label = STAGE_LABEL[stage];
      const text = `📬 *עדכון על בחור שהפנית*\n\n*${r.name}*: ${label}\n\nלכל הבחורים שהפנית כתוב *הלידים שלי*.`;
      const res = await waNotify(sql as any, r.phone, text, { name: "partner_lead_update", params: [String(r.name || "—"), label], quickReplies: ["p_my"] });
      if (!res.ok) { failed++; console.error("[partner-updates]", r.id, res.error); continue; }
      sent++;
      await sleep(GAP_MS);
    }
    await sql`UPDATE partner_referrals SET notified_stage = ${stage}, updated_at = now() WHERE id = ${r.id}`;
  }
  console.log(`[partner-updates] checked ${rows.length}, sent ${sent}, failed ${failed}`);
  return new Response(`sent ${sent}`);
};

// 15:30 UTC = 17:30 Israel in winter (18:30 in summer), after the 17:00 status sync.
export const config: Config = { schedule: "30 15 * * *" };
