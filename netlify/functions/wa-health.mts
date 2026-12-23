import type { Config } from "@netlify/functions";
import { neon } from "@neondatabase/serverless";
import { waConfigured, waState, waProviderName } from "../../lib/wa-transport";
import { cloudEnabled, ensureWabaSubscribed } from "../../lib/wa-cloud";
import { syncTemplates } from "../../lib/wa-templates";

/**
 * Hourly WhatsApp connection check for the bot. Asks Green API for the
 * instance state and stores it in whatsapp_bot_settings (shown on the bot
 * settings screen). When the instance stops being "authorized" — usually the
 * phone hasn't opened WhatsApp for ~14 days, so linked devices were logged
 * out — managers get an email, since WhatsApp itself is the thing that's down.
 *
 * Self-contained (separate esbuild context, no "@/lib/*" imports).
 */

const sql = neon(process.env.DATABASE_URL!);
const RESEND_KEY = process.env.RESEND_API_KEY;
const EMAIL_FROM = process.env.EMAIL_FROM || "נתיבים שטח <onboarding@resend.dev>";
const APP_URL = process.env.NEXTAUTH_URL || "https://netivimportal.org";

export default async () => {
  if (!waConfigured()) return Response.json({ skipped: "no whatsapp config" });
  // Green API instance state, or the Cloud API number status mapped to "authorized".
  const state = await waState(sql as any);
  // Official number: make sure Meta delivers incoming messages to our webhook.
  if (cloudEnabled()) {
    const sub = await ensureWabaSubscribed();
    console.log("[wa-health] waba subscription", JSON.stringify(sub));
    const t = await syncTemplates();
    if (t.created.length || t.failed.length) await sql`INSERT INTO wa_diag (kind, note) VALUES ('templates', ${JSON.stringify(t).slice(0, 2000)})`.catch(() => {});
    // Conference templates: keep a line in wa_diag whenever Meta changes their approval state.
    if (t.veida) await sql`INSERT INTO wa_diag (kind, note) SELECT 'veida_templates', ${t.veida}
      WHERE ${t.veida} IS DISTINCT FROM (SELECT note FROM wa_diag WHERE kind = 'veida_templates' ORDER BY id DESC LIMIT 1)`.catch(() => {});
  }

  let prev: string | null = null;
  try {
    const [row] = await sql`SELECT last_state FROM whatsapp_bot_settings WHERE id = 1`;
    prev = row?.last_state ?? null;
    await sql`UPDATE whatsapp_bot_settings SET last_state = ${state}, last_state_at = now() WHERE id = 1`;
  } catch {
    return Response.json({ state, note: "settings table not created yet" });
  }

  const wentDown = state !== "authorized" && (prev === "authorized" || prev === null);
  if (wentDown && RESEND_KEY) {
    try {
      const admins = await sql`SELECT email FROM users WHERE role = 'admin' AND status = 'active' AND COALESCE(email,'') <> ''`;
      const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:14px;color:#1f2937">
        <p><b>בוט הוואטסאפ של נתיבים מנותק</b> (מצב: ${state}).</p>
        <p>הבוט לא מקבל ולא שולח הודעות עד שיחובר מחדש (ספק: ${waProviderName()}). ב-Green API לרוב מספיק לפתוח וואטסאפ בטלפון של המספר
        או לסרוק מחדש את קוד ה-QR; ב-Cloud API — לבדוק את מצב המספר ב-WhatsApp Manager של מטא.</p>
        <p><a href="${APP_URL}/admin/settings/whatsapp-bot">מסך הגדרות הבוט</a></p></div>`;
      for (const a of admins as any[]) {
        await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${RESEND_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({ from: EMAIL_FROM, to: [a.email], subject: "⚠️ בוט הוואטסאפ מנותק", html }),
        }).catch(() => {});
      }
    } catch (e) {
      console.error("[wa-health] alert failed", e);
    }
  }
  console.log("[wa-health]", state, "prev:", prev);
  return Response.json({ state, prev, alerted: wentDown });
};

export const config: Config = {
  schedule: "0 7-18 * * *", // hourly during the day, on the same minute as the other jobs so they share one DB wake-up; the bot webhook itself runs around the clock regardless
};
