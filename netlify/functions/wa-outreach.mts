import type { Config } from "@netlify/functions";
import { neon } from "@neondatabase/serverless";
import { sendTemplate, waCall, waConfigured } from "../../lib/wa-transport";
import { cloudEnabled, templateHeader, uploadMediaFromUrl } from "../../lib/wa-cloud";
import { createHash } from "crypto";

/**
 * Personal event invitations (event_outreach), one person a minute.
 * Only rows a manager approved (status 'queued') are sent: the event image
 * with the invitation as its caption, then a short message with the
 * "register me" / "no thanks" buttons (typed 1 / 2 always works too — the
 * webhook handles the replies, see lib/whatsapp-bot/outreach.ts).
 *
 * On Green one person per run keeps the unofficial number safe (a burst of 59
 * once got it disconnected); on the official number a whole batch a run.
 * A row may name its template (conference_rsvp / veida_reveal_2) and a
 * send_after time. Not before 10:00 or after 23:00 Israel time, not on
 * Shabbat, and not while the bot is disconnected. Pause = set the rows back
 * to 'pending'.
 *
 * Self-contained (separate esbuild context, no "@/lib/*" imports).
 */

const sql = neon(process.env.DATABASE_URL!);
const APP_URL = (process.env.NEXTAUTH_URL || "https://netivimportal.org").replace(/\/$/, "");
const START_HOUR = 10;
const END_HOUR = 23;
/** Morning reminders may go out from 07:00 (everything else waits for START_HOUR). */
const EARLY_START_HOUR = 7;
const EARLY_TEMPLATES = ["academy_day_today"];
/** Exposure-day venue, one line (template params may not contain line breaks). */
const ACADEMY_VENUE = "מתחם Ashtrom Port, הירקון 5, מגדלי LYFE, בני ברק – מהלובי במעליות השקופות (ליד דוכן פיצי) לקומה 3, אין צורך לעבור בקבלה. ניווט: https://waze.com/ul/hsv8y87j8f";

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

/** "הרב דוד ויצמן" → "הרב דוד", "חיים פורוש" → "חיים". */
function greeting(name: string, firstName: string): string {
  const w = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (w[0] === "הרב" && w[1]) return `הרב ${w[1]}`;
  return String(firstName || "").trim().replace(/^\?$/, "") || w[0] || "";
}

/** Looked up once per run; Meta can't fetch its own template picture by link, so it is copied to the media store first. */
async function loadTeaser4(): Promise<{ image?: string; paramName?: string; error?: string }> {
  const h = await templateHeader("vaadat_netivim_teaser4");
  if (!h.image) return h;
  const m = await uploadMediaFromUrl(h.image);
  return { image: m.id, paramName: h.paramName, error: m.error };
}
let teaser4: ReturnType<typeof loadTeaser4> | undefined;

/** Template sends on the official number (conference invitation / broadcasts / academy invitation). */
async function sendViaTemplate(row: any, phoneKey: string, ev: any): Promise<{ ok: boolean; notReady?: boolean; error?: string; id?: string; body: string; tpl: string }> {
  const first = String(row.first_name || "").trim().replace(/^\?$/, "");
  const tpl = row.template || process.env.WA_OUTREACH_TEMPLATE || "academy_invite";
  let opts: { params: string[]; headerImage?: string; quickReplies?: string[]; paramName?: string };
  let body: string;
  if (tpl === "conference_rsvp") {
    const g = greeting(row.name, first) || "שלום";
    const inviter = String(row.inviter || "").trim() || "צוות נתיבים";
    opts = { params: [g, inviter], headerImage: `${APP_URL}/veida/invite.jpg`, quickReplies: ["outreach_yes", "outreach_no"] };
    body = `[תבנית conference_rsvp] שלום ${g}, ${inviter} מנתיבים הזמין אותך באופן אישי לועידת נתיבים תשפ"ז…\n[אגיע בעזרת השם | לא אוכל להגיע]`;
  } else if (tpl === "veida_reveal_2") {
    const g = first || greeting(row.name, first).replace(/^הרב /, "") || "";
    opts = { params: [g || "חברים"], headerImage: `${APP_URL}/veida/reveal-2.jpg` };
    body = `[תבנית veida_reveal_2] נתיב שני נחשף ✨ שבוע טוב ${g}…`;
  } else if (tpl === "veida_reveal_3") {
    const g = first || greeting(row.name, first).replace(/^הרב /, "") || "";
    opts = { params: [g || "חברים"], headerImage: `${APP_URL}/veida/reveal-3.jpg` };
    body = `[תבנית veida_reveal_3] נתיב שלישי נחשף – מסע נתיבים · שבוע טוב ${g}…`;
  } else if (tpl === "vaadat_netivim_teaser4") {
    // Fourth conference teaser, created in WhatsApp Manager: its own picture is used as the header.
    const g = first || greeting(row.name, first).replace(/^הרב /, "") || "";
    const h = await (teaser4 ??= loadTeaser4());
    body = `[תבנית ${tpl}] ועידת נתיבים | ביום שלישי, כולנו נפגשים · שבוע טוב ${g}…`;
    if (!h.image) return { ok: false, error: `אין תמונה בתבנית: ${h.error || ""}`, body, tpl };
    opts = { params: [g || "חברים"], headerImage: h.image, paramName: h.paramName };
  } else if (tpl === "veida_details" || tpl === "veida_reminder_tomorrow" || tpl === "veida_reminder_today") {
    // To conference registrants (texts in lib/wa-templates.ts). The details message asks to confirm (handleVeidaConfirm).
    const g = greeting(row.name, first) || "לך";
    const details = tpl === "veida_details";
    opts = { params: [g], headerImage: `${APP_URL}/veida/${details ? "invite" : "registration-banner"}.jpg`, ...(details ? { quickReplies: ["veida_ok", "veida_cancel"] } : {}) };
    body = details ? `[תבנית veida_details] שלום ${g}, הנה כל הפרטים לקראת ועידת נתיבים…\n[מאשר/ת הגעה | לא אוכל להגיע]`
      : `[תבנית ${tpl}] שלום ${g}, ${tpl === "veida_reminder_today" ? "היום זה קורה! נתראה הערב" : "מחר בערב נפגשים"} בוועידת נתיבים…\n[ניווט ב-Waze | ניווט ב-Google Maps]`;
  } else if (tpl === "academy_day_invite") {
    // Styled general invitation to the academy exposure day: {{1}} first name; image header; yes / no quick replies.
    const g = first || "";
    opts = { params: [g || "חבר"], headerImage: `${APP_URL}/academy/exposure-day-v2.jpg`, quickReplies: ["outreach_yes", "outreach_no"] };
    body = `[תבנית academy_day_invite] 🎓 יום החשיפה – אקדמיה משולבת שירות · שלום ${g}…\n[כן, שמרו לי מקום | לא הפעם]`;
  } else if (tpl === "academy_day_reminder" || tpl === "academy_day_today") {
    // Reminders to registrants: {{1}} first name, {{2}} venue; image header; no buttons.
    const g = first || "";
    opts = { params: [g || "חבר", ACADEMY_VENUE], headerImage: `${APP_URL}/academy/exposure-day-v2.jpg` };
    body = tpl === "academy_day_today"
      ? `[תבנית academy_day_today] ☀️ בוקר טוב ${g} – היום זה קורה! יום החשיפה 11:00–14:00 · ${ACADEMY_VENUE}`
      : `[תבנית academy_day_reminder] ⏰ תזכורת – יום החשיפה ביום חמישי 17.12, 11:00–14:00 · ${ACADEMY_VENUE}`;
  } else if (tpl === "event_invite") {
    // General invitation (no "following our conversation"): {{1}} name, {{2}} event, {{3}} when, {{4}} where; image header; yes / no quick replies.
    const g = first || "";
    opts = { params: [g || "חבר", "יום החשיפה לאקדמיה", "יום ה' 17.12 בשעה 11:00", "גוש דן"], headerImage: `${APP_URL}/academy/exposure-day-v2.jpg`, quickReplies: ["outreach_yes", "outreach_no"] };
    body = `[תבנית event_invite] שלום ${g}, מוזמנים ליום החשיפה לאקדמיה של נתיבים – יום ה' 17.12 בשעה 11:00, גוש דן…\n[כן, רשום אותי | לא הפעם]`;
  } else {
    opts = { params: [first || "חבר"], headerImage: `${APP_URL}/academy/exposure-day-v2.jpg`, quickReplies: ["outreach_yes", "outreach_no", "outreach_stop"] };
    body = `[תבנית ${tpl}] ` + caption(first, ev?.date) + "\n[כן, אשמח להשתתף | לא תודה | הסרה מרשימת התפוצה]";
  }
  let r = await sendTemplate(phoneKey, tpl, opts);
  // 132012 = parameter format mismatch: the approved template has no image header after all.
  if (!r.ok && Number(r.data?.error?.code) === 132012 && opts.headerImage) {
    r = await sendTemplate(phoneKey, tpl, { ...opts, headerImage: undefined });
  }
  if (!r.ok) {
    const code = Number(r.data?.error?.code);
    return { ok: false, notReady: [132001, 132015, 132016, 132000].includes(code), error: `${code || ""} ${r.error || "השליחה נכשלה"}`.trim(), body, tpl };
  }
  return { ok: true, id: r.id, body, tpl };
}

/** Rows that are only an announcement (no buttons): after sending they are closed, so replies go to the regular bot. */
const BROADCAST_TEMPLATES = new Set(["veida_reveal_2", "veida_reveal_3", "vaadat_netivim_teaser4", "academy_day_reminder", "academy_day_today", "veida_details", "veida_reminder_tomorrow", "veida_reminder_today"]);
/** On the official number a whole reminder goes out in one run (runs are 15 minutes apart); on Green one, to keep that number safe. */
const PER_RUN_CLOUD = 200;
const PARALLEL = 8;
/** Scheduled functions stop at 30s: past this, unsent rows go back to the queue for the next run. */
const RUN_BUDGET_MS = 18000;

async function processRow(row: any): Promise<string> {
  const [ev] = await sql`SELECT date FROM events WHERE id = ${row.event_id}`;
  const digits = String(row.phone).replace(/\D/g, "");
  const phoneKey = "972" + digits.replace(/^972/, "").replace(/^0/, "");
  const chatId = phoneKey + "@c.us";

  const supp = await suppressed(row.phone);
  if (supp === null) {
    await sql`UPDATE event_outreach SET status = 'queued', updated_at = now() WHERE id = ${row.id}`;
    return "suppression_check_failed";
  }
  if (supp) {
    await sql`UPDATE event_outreach SET status = 'declined', last_error = 'הנמען ביקש הסרה — לא נשלח', updated_at = now() WHERE id = ${row.id}`;
    return "suppressed";
  }

  if (cloudEnabled()) {
    const r = await sendViaTemplate(row, phoneKey, ev);
    if (!r.ok) {
      await sql`UPDATE event_outreach SET status = ${r.notReady ? "queued" : "failed"}, last_error = ${`${r.notReady ? "התבנית עדיין לא מאושרת: " : ""}${r.error}`.slice(0, 300)}, updated_at = now() WHERE id = ${row.id}`;
      console.error("[wa-outreach] template failed", row.id, r.tpl, r.error);
      return r.notReady ? "waiting_for_template" : "failed";
    }
    const done = BROADCAST_TEMPLATES.has(r.tpl) ? "broadcast" : "sent";
    await sql`UPDATE event_outreach SET status = ${done}, sent_at = now(), last_error = NULL, updated_at = now() WHERE id = ${row.id}`;
    // Conference invitee board: "received a message from the bot" (only over the untouched initial status).
    if (row.invitee_id && r.tpl === "conference_rsvp") {
      await sql`UPDATE veida_invitees SET status = 'bot_sent', updated_at = now() WHERE id = ${row.invitee_id} AND (status = 'invited' OR status IS NULL)`.catch(() => {});
    }
    await log(phoneKey, r.body, r.id || null, BROADCAST_TEMPLATES.has(r.tpl) ? "broadcast" : "outreach");
    return "sent";
  }

  const text = caption(String(row.first_name || "").trim().replace(/^\?$/, ""), ev?.date);
  const file = await call("sendFileByUrl", { chatId, urlFile: `${APP_URL}/academy/exposure-day-v2.jpg`, fileName: "exposure-day.jpg", caption: text }, 25000);
  if (!file.ok) {
    await sql`UPDATE event_outreach SET status = 'failed', last_error = ${file.error || "השליחה נכשלה"}, updated_at = now() WHERE id = ${row.id}`;
    console.error("[wa-outreach] image failed", row.id, file.error);
    return "failed";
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
  return "sent";
}

export default async () => {
  teaser4 = undefined;
  if (!waConfigured()) return Response.json({ skipped: "no_config" });
  const { hour, wd } = israelNow();
  // Quiet: Shabbat (Friday from 14:00 until Saturday 18:00) and nights.
  if ((wd === 6 && hour < 18) || (wd === 5 && hour >= 14) || hour < EARLY_START_HOUR || hour >= END_HOUR) return Response.json({ skipped: "quiet_hours" });
  // Between 07:00 and START_HOUR only morning reminders go out.
  const earlyOnly = hour < START_HOUR;

  try {
    await sql`UPDATE event_outreach SET status = 'failed', last_error = 'השליחה נקטעה — לא ידוע אם נשלחה', updated_at = now()
      WHERE status = 'sending' AND updated_at < now() - interval '10 minutes'`;
  } catch {
    return Response.json({ skipped: "table not created yet" });
  }
  const [settings] = await sql`SELECT last_state FROM whatsapp_bot_settings LIMIT 1`;
  if (!cloudEnabled() && settings?.last_state && settings.last_state !== "authorized") return Response.json({ skipped: `bot ${settings.last_state}` });

  // Test rows first, then by id; rows with a send time wait for it.
  const limit = cloudEnabled() ? PER_RUN_CLOUD : 1;
  const rows = await sql`UPDATE event_outreach SET status = 'sending', updated_at = now()
    WHERE id IN (SELECT id FROM event_outreach WHERE status = 'queued' AND (send_after IS NULL OR send_after <= now())
      AND (${earlyOnly} = false OR template = ANY(${EARLY_TEMPLATES}))
      ORDER BY is_test DESC, id LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    RETURNING *`;
  if (!rows.length) return Response.json({ sent: 0 });
  const out: Record<string, number> = {};
  const started = Date.now();
  const pending = [...(rows as any[])].sort((a, b) => Number(b.is_test) - Number(a.is_test) || Number(a.id) - Number(b.id));
  const worker = async () => { for (let row = pending.shift(); row; row = Date.now() - started < RUN_BUDGET_MS ? pending.shift() : undefined) {
    let res = "failed";
    try { res = await processRow(row); } catch (e) {
      console.error("[wa-outreach] row", row.id, e instanceof Error ? e.message : e);
      await sql`UPDATE event_outreach SET status = 'failed', last_error = ${String(e instanceof Error ? e.message : e).slice(0, 300)}, updated_at = now() WHERE id = ${row.id}`.catch(() => {});
    }
    out[res] = (out[res] || 0) + 1;
  } };
  await Promise.all(Array.from({ length: cloudEnabled() ? PARALLEL : 1 }, worker));
  if (pending.length) {
    await sql`UPDATE event_outreach SET status = 'queued', updated_at = now() WHERE status = 'sending' AND id = ANY(${pending.map(r => Number(r.id))}::bigint[])`;
    out.requeued = pending.length;
  }
  console.log("[wa-outreach]", JSON.stringify(out));
  return Response.json(out);
};

export const config: Config = {
  // Every 15 minutes on the same minutes as the other daytime jobs (:00/:15/:30/:45), so they share one
  // DB wake-up and Neon can scale to zero in between. Every minute kept the compute awake all day (free-plan CU-hours).
  schedule: "*/15 * * * *",
};
