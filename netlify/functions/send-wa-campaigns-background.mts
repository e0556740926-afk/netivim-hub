import { neon } from "@neondatabase/serverless";
import { runWorker, inSendingHours, type Db } from "../../lib/messaging/core";

/**
 * Background sender for WhatsApp campaigns (up to 15 min per run). One
 * message every 20–40 seconds from the bot number, so a list of registrants
 * never looks like a burst to WhatsApp. Started by send-campaigns (every 15
 * min, daytime) and right after approval; a lease in app_settings keeps two
 * runs from sending at once. Stops at 20:00 Israel time.
 * Imports lib/messaging/core relatively (it only uses the DB client it's handed).
 */
export default async (req: Request) => {
  if (req.headers.get("x-netivim-secret") !== (process.env.NEXTAUTH_SECRET || "-")) return new Response("forbidden", { status: 403 });
  if (!process.env.DATABASE_URL || !inSendingHours()) return new Response("idle");
  const sql = neon(process.env.DATABASE_URL) as unknown as Db;
  const LEASE = "wa_campaign_worker_lease";
  await sql`INSERT INTO app_settings (key, value) VALUES (${LEASE}, '1970-01-01T00:00:00Z') ON CONFLICT (key) DO NOTHING`;
  const [got] = await sql`UPDATE app_settings SET value = now()::text WHERE key = ${LEASE} AND value::timestamptz < now() - interval '14 minutes' RETURNING key`;
  if (!got) return new Response("busy");
  try {
    const log = await runWorker(sql, process.env as Record<string, string | undefined>, { budgetMs: 13 * 60_000, only: "whatsapp" });
    if (log.claimed) console.log("[send-wa-campaigns]", JSON.stringify(log));
    return new Response(JSON.stringify(log));
  } catch (e: any) {
    console.error("[send-wa-campaigns] failed:", e?.message || e);
    return new Response("error", { status: 500 });
  } finally {
    await sql`UPDATE app_settings SET value = '1970-01-01T00:00:00Z' WHERE key = ${LEASE}`.catch(() => null);
  }
};
