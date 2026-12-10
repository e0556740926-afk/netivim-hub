import type { Config } from "@netlify/functions";
import { neon } from "@neondatabase/serverless";
import { sendTemplate, waCall, waConfigured } from "../../lib/wa-transport";
import { cloudEnabled } from "../../lib/wa-cloud";
import { createHash } from "crypto";

/**
 * Personal event invitations (event_outreach), one person a minute.
 * Only rows a manager approved (status 'queued') are sent: the event image
 * with the invitation as its caption, then a short message with the
 * "register me" / "no thanks" buttons (typed 1 / 2 always works too — the
 * webhook handles the replies, see lib/whatsapp-bot/outreach.ts).
 *
 * One person per run keeps the unofficial number safe (a burst of 59 once
 * got it disconnected). Not before 10:00 or after 23:00 Israel time, not on
 * Shabbat, and not while the bot is disconnected. Pause = set the rows back
 * to 'pending'.
 *
 * Self-contained (separate esbuild context, no "@/lib/*" imports).
 */

const sql = neon(process.env.DATABASE_URL!);
const APP_URL = (process.env.NEXTAUTH_URL || "https://netivimportal.org").replace(/\/$/, "");
const START_HOUR = 10;
const END_HOUR = 23;

async function call(method: string, payload: any, timeoutMs: number): Promise<{ ok: boolean; id?: string; error?: string }> {
  const r = await waCall(sql as any, method, payload, timeoutMs);
  return r.ok ? { ok: true, id: r.id } : { ok: false, error: r.error || "send_failed" };
}

/** Israel wall-clock hour and weekday (0 = Sunday). */
function israelNow(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", hour: "numeric", hourCycle: "h23", weekday: "short" }).formatToParts(now);
  const hour = Number(parts.find(p => p.type === "hour")?.value);
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.find(p => p.type === "weekday")?.value || "");
  return { hour, wd };
}

// Mirrors hebrewNumeral / hebrewDate in lib/veida.ts — keep in step.
const ONES = ["", "א", "ב", "ג", "ד", "ה", "ו", "ז", "ח", "ט"], TENS = ["", "י", "כ", "ל", "מ", "נ", "ס", "ע", "פ", "צ"], HUNDREDS = ["", "ק", "ר", "ש", "ת"];
function hebrewNumeral(n: number): string {
  let s = "", x = n % 1000;
  while (x >= 400) { s += "ת"; x -= 400; }
  if (x >= 100) { s += HUNDREDS[Math.floor(x / 100)]; x %= 100; }
  if (x === 15) s += "טו"; else if (x === 16) s += "טז"; else { s += TENS[Math.floor(x / 10)]; s += ONES[x % 10]; }
  return s.length === 1 ? s + "׳" : s.slice(0, -1) + "״" + s.slice(-1);
}
function hebrewDay(iso: string): string {
  const d = new Date(iso.slice(0, 10) + "T12:00:00");
  const parts = new Intl.DateTimeFormat("he-IL-u-ca-hebrew", { day: "numeric", month: "long" }).formatToParts(d);
  const day = Number(parts.find(p => p.type === "day")?.value);
  const month = parts.find(p => p.type === "month")?.value || "";
  return day && month ? `${hebrewNumeral(day)} ב${month.replace(/^ב/, "")}` : "";
}
const isoOf = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v || "").slice(0, 10));

/** The invitation text for the academy exposure day (event 2). */
function caption(first: string, eventDate: unknown): string {
  const iso = isoOf(eventDate);
  const [, m, d] = iso.split("-");
  return [
    first ? `שלום ${first} 👋` : "שלום 👋",
    `בהמשך לשיחה שלנו: ביום חמישי, ${hebrewDay(iso)} (${Number(d)}.${Number(m)}), יתקיים *כנס חשיפה למסלולי שירות משולב תואר אקדמי*, בשעות 11:00–14:00 בגוש דן.`,
    "",
    "*בכנס יהיו נציגים של כל ששת המסלולים, והם יענו לך על כל השאלות.* תהיה גם הרצאה בתחום הפיננסי וכיבוד.",
    "המקום נגיש בתחבורה ציבורית ויש חניונים באזור.",
    "",
    "הכניסה לנרשמים מראש בלבד 👇",
  ].join("\n");
}
const BUTTONS_TEXT = "רוצה שנרשום אותך לכנס?\n\nלהסרה מרשימת התפוצה השב \"הסר\".";
const TEXT_FALLBACK = "רוצה שנרשום אותך לכנס?\nהשב *1* לאישור, או *2* אם לא רלוונטי.\n\nלהסרה מרשימת התפוצה השב \"הסר\".";

async function suppressed(phone: string): Promise<boolean | null> {
  const digits = phone.replace(/\D/g, "");
  const e164 = "+972" + digits.replace(/^0/, "").replace(/^972/, "");
  const hash = "sha256:" + createHash("sha256").update(e164).digest("hex");
  try {
    const [hit] = await sql`SELECT 1 AS x FROM msg_suppressions WHERE (value_norm = ANY(${[e164, hash]}::text[])
      OR right(regexp_replace(value_norm, '\\D', '', 'g'), 9) = ${digits.slice(-9)}) AND channel IN ('whatsapp', 'all') LIMIT 1`;
    return !!hit;
  } catch { return null; }
}

async function log(phoneKey: string, body: string, id: string | null, kind: string) {
  await sql`INSERT INTO whatsapp_messages (phone, case_id, direction, body, wa_message_id, sender_name, status, kind)
    VALUES (${phoneKey}, ${null}, 'out', ${body.slice(0, 2000)}, ${id}, ${"הזמנה לאירוע"}, 'sent', ${kind})`.catch(() => {});
}

export default async () => {
  if (!waConfigured()) return Response.json({ skipped: "no_config" });
  const { hour, wd } = israelNow();
  if (wd === 6 || (wd === 5 && hour >= 14) || hour < START_HOUR || hour >= END_HOUR) return Response.json({ skipped: "quiet_hours" });

  try {
    await sql`UPDATE event_outreach SET status = 'failed', last_error = 'השליחה נקטעה — לא ידוע אם נשלחה', updated_at = now()
      WHERE status = 'sending' AND updated_at < now() - interval '10 minutes'`;
  } catch {
    return Response.json({ skipped: "table not created yet" });
  }
  const [settings] = await sql`SELECT last_state FROM whatsapp_bot_settings LIMIT 1`;
  if (!cloudEnabled() && settings?.last_state && settings.last_state !== "authorized") return Response.json({ skipped: `bot ${settings.last_state}` });

  // Test rows first, then by id. One person per run.
  const rows = await sql`UPDATE event_outreach SET status = 'sending', updated_at = now()
    WHERE id IN (SELECT id FROM event_outreach WHERE status = 'queued' ORDER BY is_test DESC, id LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING *`;
  const row: any = rows[0];
  if (!row) return Response.json({ sent: 0 });
  const [ev] = await sql`SELECT date FROM events WHERE id = ${row.event_id}`;

  const digits = String(row.phone).replace(/\D/g, "");
  const phoneKey = "972" + digits.replace(/^972/, "").replace(/^0/, "");
  const chatId = phoneKey + "@c.us";

  const supp = await suppressed(row.phone);
  if (supp === null) {
    await sql`UPDATE event_outreach SET status = 'queued', updated_at = now() WHERE id = ${row.id}`;
    return Response.json({ skipped: "suppression check failed" });
  }
  if (supp) {
    await sql`UPDATE event_outreach SET status = 'declined', last_error = 'הנמען ביקש הסרה — לא נשלח', updated_at = now() WHERE id = ${row.id}`;
    return Response.json({ skipped: "suppressed" });
  }

  // Official number: the invitation is the approved marketing template (image
  // header + quick replies). Its buttons come back as outreach_yes / _no / _stop.
  if (cloudEnabled()) {
    const first = String(row.first_name || "").trim().replace(/^\?$/, "");
    const tpl = process.env.WA_OUTREACH_TEMPLATE || "academy_invite";
    const r = await sendTemplate(phoneKey, tpl, {
      params: [first || "חבר"],
      headerImage: `${APP_URL}/academy/exposure-day-v2.jpg`,
      quickReplies: ["outreach_yes", "outreach_no", "outreach_stop"],
    });
    if (!r.ok) {
      // Template missing / not approved yet / paused: keep the row queued and try again later.
      const code = Number(r.data?.error?.code);
      const notReady = [132001, 132015, 132016, 132000].includes(code);
      await sql`UPDATE event_outreach SET status = ${notReady ? "queued" : "failed"}, last_error = ${`${notReady ? "התבנית עדיין לא מאושרת: " : ""}${r.error || "השליחה נכשלה"}`.slice(0, 300)}, updated_at = now() WHERE id = ${row.id}`;
      console.error("[wa-outreach] template failed", row.id, code, r.error);
      return Response.json({ failed: notReady ? 0 : 1, waiting_for_template: notReady });
    }
    await sql`UPDATE event_outreach SET status = 'sent', sent_at = now(), last_error = NULL, updated_at = now() WHERE id = ${row.id}`;
    await log(phoneKey, `[תבנית ${tpl}] ` + caption(first, ev?.date) + "\n[כן, אשמח להשתתף | לא תודה | הסרה מרשימת התפוצה]", r.id || null, "outreach");
    return Response.json({ sent: 1, template: tpl });
  }

  const text = caption(String(row.first_name || "").trim().replace(/^\?$/, ""), ev?.date);
  const file = await call("sendFileByUrl", { chatId, urlFile: `${APP_URL}/academy/exposure-day-v2.jpg`, fileName: "exposure-day.jpg", caption: text }, 25000);
  if (!file.ok) {
    await sql`UPDATE event_outreach SET status = 'failed', last_error = ${file.error || "השליחה נכשלה"}, updated_at = now() WHERE id = ${row.id}`;
    console.error("[wa-outreach] image failed", row.id, file.error);
    return Response.json({ failed: 1 });
  }
  await sql`UPDATE event_outreach SET status = 'sent', sent_at = now(), last_error = NULL, updated_at = now() WHERE id = ${row.id}`;
  await log(phoneKey, "[📎 exposure-day.jpg] " + text, file.id || null, "outreach");

  await new Promise(r => setTimeout(r, 1500));
  const btn = await call("sendInteractiveButtonsReply", {
    chatId, body: BUTTONS_TEXT, footer: "אפשר גם להשיב 1 או 2",
    buttons: [{ buttonId: "outreach_yes", buttonText: "✅ רשמו אותי" }, { buttonId: "outreach_no", buttonText: "לא תודה" }],
  }, 10000);
  if (btn.ok) {
    await log(phoneKey, BUTTONS_TEXT + "\n[✅ רשמו אותי | לא תודה]", btn.id || null, "button");
  } else {
    console.error("[wa-outreach] buttons failed, text fallback", row.id, btn.error);
    const t = await call("sendMessage", { chatId, message: TEXT_FALLBACK }, 8000);
    await log(phoneKey, TEXT_FALLBACK, t.id || null, "text");
    if (!t.ok) await sql`UPDATE event_outreach SET last_error = ${"התמונה נשלחה, הכפתורים והטקסט נכשלו: " + (t.error || "")}, updated_at = now() WHERE id = ${row.id}`;
  }
  console.log("[wa-outreach] sent", row.id, btn.ok ? "buttons" : "text");
  return Response.json({ sent: 1, buttons: btn.ok });
};

export const config: Config = {
  schedule: "* * * * *",
};
