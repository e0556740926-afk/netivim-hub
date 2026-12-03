import type { Config } from "@netlify/functions";
import { neon } from "@neondatabase/serverless";
import { applyRetention, retentionDryRun } from "../../lib/retention";

/**
 * Weekly retention run (privacy plan): anonymises registrants and companions
 * past their retention period and trims old message logs. Does nothing until
 * a manager turns it on at /admin/settings/privacy (app_settings
 * privacy_retention_enabled = true); until then it only logs what it would do.
 */
export default async () => {
  if (!process.env.DATABASE_URL) return new Response("no db");
  const sql = neon(process.env.DATABASE_URL) as any;
  try {
    const [t] = await sql`SELECT to_regclass('event_messages') IS NOT NULL AS ok`;
    if (!t?.ok) return new Response("migration_pending");
    const [s] = await sql`SELECT value FROM app_settings WHERE key = 'privacy_retention_enabled'`;
    if (s?.value !== "true") {
      const would = await retentionDryRun(sql);
      console.log("[privacy-retention] off — would change:", JSON.stringify(would));
      return new Response(JSON.stringify({ enabled: false, would }));
    }
    const done = await applyRetention(sql);
    console.log("[privacy-retention]", JSON.stringify(done));
    await sql`INSERT INTO audit_log (entity_type, entity_id, action, actor_name, summary)
      VALUES ('setting', 0, 'delete', 'מערכת', ${`פרטיות: מחיקה לפי תקופות שמירה — ${Object.entries(done).map(([k, n]) => `${k}=${n}`).join(", ")}`})`.catch(() => null);
    return new Response(JSON.stringify({ enabled: true, done }));
  } catch (e: any) {
    console.error("[privacy-retention] failed:", e?.message || e);
    return new Response("error", { status: 500 });
  }
};

export const config: Config = { schedule: "30 3 * * 0" }; // Sundays 03:30 UTC
