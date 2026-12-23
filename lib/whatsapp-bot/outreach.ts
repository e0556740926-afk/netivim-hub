// Replies to a personal event invitation sent from event_outreach (see
// netlify/functions/wa-outreach.mts). "Register me" registers the person to
// the event exactly like a manual add; "no thanks" closes the invitation.
// Best-effort: a failure here never breaks the webhook.
import sql from "@/lib/db";
import { sendWhatsApp } from "@/lib/whatsapp";
import { sendRegistrationConfirmation, notifyManagersOfRegistration } from "@/lib/event-notify";
import { sendTemplate } from "@/lib/wa-transport";
import { cloudEnabled, cloudSend, cloudTo, ctaUrlPayload, buttonsPayloadCloud, imagePayload } from "@/lib/wa-cloud";
import { COMPANION_NO, COMPANION_YES, parseCompanionAnswer, parseCompanionDetails } from "./companion-parse";
import { whenLine } from "@/lib/veida";
import { regNo, VEIDA_WHEN_SHORT } from "@/lib/veida";
import { parseVeidaConfirm, parseOutreachReply, greetingName, OUTREACH_YES, OUTREACH_NO, OUTREACH_INFO } from "./outreach-parse";

export const OUTREACH_SENDER = "הזמנה לאירוע";

type Log = (dir: "in" | "out", body: string, sender: string, kind?: string, meta?: any) => Promise<void>;

let ready: boolean | null = null;
async function tableReady(): Promise<boolean> {
  if (ready) return true;
  try {
    const [r] = await sql`SELECT to_regclass('event_outreach') IS NOT NULL AS ok`;
    ready = !!r?.ok;
    return ready;
  } catch { return false; }
}

const nudge = (veida: boolean) => `רק כדי לוודא 🙂 ${veida ? "לאישור הגעה לוועידה" : "לרישום לכנס"} השב *1*, ואם זה לא רלוונטי השב *2*.`;
const FORWARDED = "תודה, העברתי את ההודעה לצוות שלנו ויחזרו אליך בהקדם 🙏";
const DECLINED = "תודה, לא נטריד 🙏";

const ORIGIN = () => (process.env.NEXTAUTH_URL || "https://netivimportal.org").replace(/\/$/, "");
const COMPANION_ASK = "מעולה! שלחו בהודעה אחת את פרטי המלווה:\n*שם מלא, תפקיד, טלפון*\n\nלמשל: ישראל ישראלי, רכז נוער, 050-1234567";

// ── Public join link for the academy exposure day ─────────────────────
/** The event the join link registers to (the academy exposure day). */
const JOIN_EVENT_ID = Number(process.env.WA_JOIN_EVENT_ID || 2);
const JOIN_SOURCE = "קישור לבוט (הרשמה עצמית)";
const JOIN_WHEN = "יום חמישי, ז׳ בטבת (17.12), 11:00–14:00";
const JOIN_VENUE = "מתחם Ashtrom Port, הירקון 5, מגדלי LYFE, בני ברק\nמהלובי עולים במעליות השקופות (ליד דוכן פיצי) לקומה 3 – אין צורך לעבור בקבלה";
const JOIN_WAZE = "https://waze.com/ul/hsv8y87j8f";
const JOIN_DETAILS = `🎓 *יום החשיפה – אקדמיה משולבת שירות*

📅 ${JOIN_WHEN}
📍 ${JOIN_VENUE}
🚗 ניווט: ${JOIN_WAZE}

נציגים של כל ששת המסלולים של אקדמיה משולבת שירות יהיו שם, עם תשובות לכל השאלות – ואפשר לשבת איתם אישית.
ההשתתפות בהרשמה מראש.`;

function firstToken(name: string | null): string {
  const w = String(name || "").trim().split(/\s+/)[0] || "";
  return /^[\p{L}'׳-]{2,}$/u.test(w) ? w : "";
}

async function sendJoinButtons(phoneKey: string, body: string, buttons: { id: string; label: string }[], rowId: number, log: Log, fallback: string) {
  const to = cloudEnabled() ? cloudTo(phoneKey) : null;
  const b = to ? await cloudSend(buttonsPayloadCloud(to, body, buttons)) : { ok: false };
  if (!b.ok) await sendWhatsApp(phoneKey, `${body}\n\n${fallback}`);
  await log("out", `${body} [${buttons.map(x => x.label).join(" | ")}]`, OUTREACH_SENDER, "button", { outreachId: rowId });
}

/**
 * Someone opened the public join link (the prefilled text arrived). Opens an
 * invitation row for them (or reuses the one they have) and asks: register me
 * / more details. The buttons are then handled by handleOutreachReply.
 * Returns true when handled.
 */
export async function handleJoinLink(p: { phoneKey: string; text: string; isStaff: boolean; senderName: string | null; log: Log }): Promise<boolean> {
  if (!(await tableReady())) return false;
  const tail = p.phoneKey.slice(-9);
  const phone = "0" + tail;
  const name = (p.senderName || "").trim().slice(0, 120);
  const first = firstToken(name);
  const [row] = await sql`INSERT INTO event_outreach (event_id, name, first_name, phone, phone_tail, source, status, is_test, template, sent_at)
    VALUES (${JOIN_EVENT_ID}, ${name || null}, ${first}, ${phone}, ${tail}, ${JOIN_SOURCE}, 'sent', ${p.isStaff}, 'join_link', now())
    ON CONFLICT (event_id, phone_tail) DO UPDATE SET
      status = CASE WHEN event_outreach.status = 'registered' THEN 'registered' ELSE 'sent' END,
      sent_at = COALESCE(event_outreach.sent_at, now()), nudged_at = NULL, last_error = NULL,
      name = COALESCE(NULLIF(event_outreach.name, ''), EXCLUDED.name),
      first_name = COALESCE(NULLIF(event_outreach.first_name, ''), EXCLUDED.first_name),
      updated_at = now()
    RETURNING *`;
  if (!row) return false;
  await p.log("in", p.text, name || "פונה מהקישור", "text", { outreachId: Number(row.id), eventId: JOIN_EVENT_ID, joinLink: true });
  if (row.status === "registered") {
    const t = `אתה כבר רשום ליום החשיפה ✓${row.attendee_id ? ` (מספר הרשמה ${regNo(row.attendee_id)})` : ""}\n📅 ${JOIN_WHEN}\nנתראה!`;
    await sendWhatsApp(p.phoneKey, t);
    await p.log("out", t, OUTREACH_SENDER, "text", { outreachId: Number(row.id) });
    return true;
  }
  const g = greetingName(row.first_name);
  const to = cloudEnabled() ? cloudTo(p.phoneKey) : null;
  if (to) {
    const img = await cloudSend(imagePayload(to, `${ORIGIN()}/academy/exposure-day-v2.jpg`));
    await p.log("out", img.ok ? "[📎 exposure-day-v2.jpg]" : `[תמונה נכשלה: ${img.error || ""}]`, OUTREACH_SENDER, "image", { outreachId: Number(row.id) });
  }
  await sendJoinButtons(p.phoneKey,
    `שלום${g ? " " + g : ""}! 👋\nכיף שפנית 🎓\n*יום החשיפה – אקדמיה משולבת שירות*\n📅 ${JOIN_WHEN} · בני ברק\n\nמה תרצה?`,
    [{ id: OUTREACH_YES, label: "✅ לרשום אותי" }, { id: OUTREACH_INFO, label: "ℹ️ פרטים נוספים" }],
    Number(row.id), p.log, "השב *1* לרישום, או כתוב *פרטים* לפרטים נוספים.");
  return true;
}

/**
 * Conference only, right after a WhatsApp "I'll come" (the 24h window is open,
 * so these are free): an "add to calendar" link button, then "coming with a
 * companion?" buttons. Moves the row to stage ask_companion.
 */
async function afterVeidaRsvp(rowId: number, phoneKey: string, log: Log) {
  if (!cloudEnabled()) return;
  const to = cloudTo(phoneKey);
  if (!to) return;
  await sendVeidaCalendar(rowId, phoneKey, log);
  const q = "תגיע עם מלווה? 🙂";
  const b = await cloudSend(buttonsPayloadCloud(to, q, [{ id: COMPANION_YES, label: "כן, עם מלווה" }, { id: COMPANION_NO, label: "רק אני" }]));
  if (!b.ok) await sendWhatsApp(phoneKey, `${q}\nהשב *1* אם תגיע עם מלווה, או *2* אם רק אתה.`);
  await log("out", q + " [כן, עם מלווה | רק אני]", OUTREACH_SENDER, "button", { outreachId: rowId });
  await sql`UPDATE event_outreach SET stage = 'ask_companion', updated_at = now() WHERE id = ${rowId}`;
}

/** "Add to calendar" for the conference: a link button on the official number, a plain link otherwise. */
async function sendVeidaCalendar(rowId: number, phoneKey: string, log: Log) {
  const to = cloudEnabled() ? cloudTo(phoneKey) : null;
  const cal = to ? await cloudSend(ctaUrlPayload(to, "📅 שמרו את התאריך ביומן – יום שלישי, י״ט בטבת (29.12), אולם צהלה, רמת השרון.", "הוספה ליומן", `${ORIGIN()}/api/veida-calendar`)) : { ok: false as const, error: "" };
  if (to) await log("out", cal.ok ? "📅 שמרו את התאריך ביומן [הוספה ליומן]" : `[כפתור יומן נכשל: ${(cal as any).error || ""}]`, OUTREACH_SENDER, "button", { outreachId: rowId });
  if (!cal.ok) {
    const t = await sendWhatsApp(phoneKey, `📅 להוספה ליומן: ${ORIGIN()}/api/veida-calendar`);
    await log("out", "📅 להוספה ליומן (קישור)", OUTREACH_SENDER, "text", { outreachId: rowId, ok: !!t.ok });
  }
}

/** The companion part of the conversation. Returns true when the message was handled here. */
async function handleCompanionStage(row: any, p: { phoneKey: string; text: string; buttonId: string | null; senderName: string | null; log: Log }, reply: (t: string) => Promise<any>): Promise<boolean> {
  const who = row.name || p.senderName || "נמען";
  if (row.stage === "ask_companion") {
    const a = parseCompanionAnswer(p.text, p.buttonId);
    if (a === "other") return false;
    await p.log("in", p.text || `[${p.buttonId}]`, who, p.buttonId ? "button" : "text", { outreachId: Number(row.id) });
    if (a === "no") {
      await sql`UPDATE event_outreach SET stage = 'done', updated_at = now() WHERE id = ${row.id}`;
      await reply("מעולה, נתראה בוועידה! 🙏");
    } else {
      await sql`UPDATE event_outreach SET stage = 'await_companion', updated_at = now() WHERE id = ${row.id}`;
      await reply(COMPANION_ASK);
    }
    return true;
  }
  if (row.stage === "await_companion") {
    // Changed their mind.
    if (parseCompanionAnswer(p.text, p.buttonId) === "no") {
      await p.log("in", p.text || `[${p.buttonId}]`, who, "text", { outreachId: Number(row.id) });
      await sql`UPDATE event_outreach SET stage = 'done', updated_at = now() WHERE id = ${row.id}`;
      await reply("בסדר, רשמנו שתגיע לבד. נתראה בוועידה! 🙏");
      return true;
    }
    const d = parseCompanionDetails(p.text);
    await p.log("in", p.text || `[${p.buttonId}]`, who, "text", { outreachId: Number(row.id) });
    if (!d) { await reply("לא הצלחתי לזהות 🙏 צריך שם מלא, תפקיד ומספר נייד של המלווה, בהודעה אחת.\nלמשל: ישראל ישראלי, רכז נוער, 050-1234567\n\nאם אין מלווה – השב *רק אני*."); return true; }
    if (row.is_test || !row.attendee_id) {
      await sql`UPDATE event_outreach SET stage = 'done', updated_at = now() WHERE id = ${row.id}`;
      await reply(`✅ (בדיקה) כאן נשמרת בקשת מלווה: ${d.name}${d.role ? ` · ${d.role}` : ""} · ${d.phone}\nהמנהלים מקבלים הודעה ומאשרים במערכת, והנרשם מקבל עדכון כשהבקשה מאושרת או נדחית. (בבדיקה לא נשמר כלום.)`);
      return true;
    }
    const extra = JSON.stringify({ role_org: d.role, via: "whatsapp" });
    const [existing] = await sql`SELECT id FROM event_attendees WHERE event_id = ${row.event_id} AND companion_of = ${row.attendee_id} ORDER BY id LIMIT 1`;
    if (existing) await sql`UPDATE event_attendees SET name = ${d.name}, phone = ${d.phone}, registration_answers = ${extra}::jsonb WHERE id = ${existing.id}`;
    else await sql`INSERT INTO event_attendees(event_id, name, phone, email, waitlisted, source, companion_of, registration_answers)
      VALUES (${row.event_id}, ${d.name}, ${d.phone}, '', true, 'companion', ${row.attendee_id}, ${extra}::jsonb)`;
    await sql`UPDATE event_outreach SET stage = 'done', updated_at = now() WHERE id = ${row.id}`;
    await reply(`קיבלנו ✓ בקשת המלווה (${d.name}) ממתינה לאישור – נעדכן אותך כאן.`);
    try {
      const admins = await sql`SELECT phone FROM users WHERE role = 'admin' AND status = 'active' AND COALESCE(phone, '') <> ''`;
      const text = [`🧑‍🤝‍🧑 *בקשת מלווה ל${row.event_name}*`, `👤 ${row.name} מבקש להביא את:`, `${d.name}${d.role ? ` · ${d.role}` : ""} · ${d.phone}`, `לאישור או דחייה: ${ORIGIN()}/admin/events?manage=${row.event_id}`].join("\n");
      for (const m of admins as any[]) await sendWhatsApp(m.phone, text).catch(() => null);
    } catch {}
    return true;
  }
  return false;
}

// ── Conference: bot link from the invitee board ──────────────────────
const VEIDA_EVENT_ID = Number(process.env.WA_VEIDA_EVENT_ID || 1);
const VEIDA_JOIN_SOURCE = "קישור לבוט מלוח המוזמנים";

/**
 * Someone sent the conference bot link's text (veidaInviteMessage on the board).
 * The phone is looked up in the invitee list: a known invitee is greeted by
 * name and role and asked "alone or with a companion?" — the answer registers
 * them (see stage join_companion). A number not on the list gets the
 * registration page link. Returns true when handled.
 */
export async function handleVeidaJoin(p: { phoneKey: string; text: string; senderName: string | null; log: Log }): Promise<boolean> {
  if (!(await tableReady())) return false;
  const tail = p.phoneKey.slice(-9);
  const reply = async (t: string, meta: any = null) => { const r = await sendWhatsApp(p.phoneKey, t); await p.log("out", t, OUTREACH_SENDER, "text", meta); return r; };
  const [inv] = await sql`SELECT id, name, role, owner FROM veida_invitees
    WHERE event_id = ${VEIDA_EVENT_ID} AND deleted_at IS NULL AND right(regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g'), 9) = ${tail}
    ORDER BY id LIMIT 1`;
  const [att] = await sql`SELECT id FROM event_attendees WHERE event_id = ${VEIDA_EVENT_ID} AND companion_of IS NULL AND declined_at IS NULL
    AND right(regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g'), 9) = ${tail} ORDER BY id LIMIT 1`;

  if (!inv) {
    await p.log("in", p.text, p.senderName || "פונה מהקישור", "text", { eventId: VEIDA_EVENT_ID, veidaJoin: true });
    if (att) { await reply(`אתה כבר רשום לוועידת נתיבים ✓ (מספר הרשמה ${regNo(att.id)})\n📅 ${VEIDA_WHEN_SHORT}\nנתראה!`); return true; }
    const [ev] = await sql`SELECT slug FROM events WHERE id = ${VEIDA_EVENT_ID}`;
    await reply(`שלום! 👋\nלא מצאתי את המספר הזה ברשימת המוזמנים לוועידת נתיבים.\nאפשר להירשם כאן בפחות מדקה:\n${ORIGIN()}/register/${ev?.slug || "event-" + VEIDA_EVENT_ID}`);
    return true;
  }

  const name = String(inv.name || "").trim() || p.senderName || "";
  const first = firstToken(name);
  const registered = !!att;
  const [row] = await sql`INSERT INTO event_outreach (event_id, name, first_name, phone, phone_tail, source, status, is_test, template, sent_at, invitee_id, inviter, stage, attendee_id)
    VALUES (${VEIDA_EVENT_ID}, ${name}, ${first}, ${"0" + tail}, ${tail}, ${VEIDA_JOIN_SOURCE}, ${registered ? "registered" : "sent"}, false, 'veida_join', now(),
      ${Number(inv.id)}, ${inv.owner || null}, ${registered ? "done" : "join_companion"}, ${registered ? Number(att.id) : null})
    ON CONFLICT (event_id, phone_tail) DO UPDATE SET
      status = EXCLUDED.status,
      stage = CASE WHEN EXCLUDED.status = 'registered' THEN COALESCE(event_outreach.stage, 'done') ELSE 'join_companion' END,
      attendee_id = EXCLUDED.attendee_id, invitee_id = EXCLUDED.invitee_id,
      inviter = COALESCE(EXCLUDED.inviter, event_outreach.inviter),
      name = EXCLUDED.name, first_name = EXCLUDED.first_name, is_test = false,
      sent_at = now(), nudged_at = NULL, forwarded_at = NULL, last_error = NULL, updated_at = now()
    RETURNING *`;
  if (!row) return false;
  const meta = { outreachId: Number(row.id), eventId: VEIDA_EVENT_ID, veidaJoin: true };
  await p.log("in", p.text, name || "מוזמן", "text", meta);

  if (registered) {
    await sql`UPDATE veida_invitees SET status = 'registered', attendee_id = COALESCE(attendee_id, ${Number(att.id)}), updated_at = now() WHERE id = ${Number(inv.id)}`.catch(() => {});
    await reply(`שלום${first ? " " + first : ""}! אתה כבר רשום לוועידת נתיבים ✓ (מספר הרשמה ${regNo(att.id)})\n📅 ${VEIDA_WHEN_SHORT}\nנתראה!`, meta);
    return true;
  }
  const role = String(inv.role || "").trim();
  const owner = String(inv.owner || "").trim();
  const body = [
    `שלום ${name}${role ? `, ${role}` : ""} 👋`,
    owner ? `${owner} הזמין אותך לוועידת נתיבים 🎉` : "שמחים שבחרת להירשם לוועידת נתיבים 🎉",
    `📅 ${VEIDA_WHEN_SHORT}`,
    "",
    "כדי להשלים את ההרשמה – תגיע לבד או עם מלווה?",
  ].join("\n");
  await sendJoinButtons(p.phoneKey, body, [{ id: COMPANION_NO, label: "רק אני" }, { id: COMPANION_YES, label: "עם מלווה" }],
    Number(row.id), p.log, "השב *2* אם רק אתה, או *1* אם תגיע עם מלווה.");
  return true;
}

/**
 * A registrant answers the veida_details message ("are you coming?"). Yes →
 * "confirmed" on the board; no → the registration (and its companions) is
 * cancelled, so reminders skip them. Pressing "yes" later restores it.
 * Returns true when handled.
 */
export async function handleVeidaConfirm(p: { phoneKey: string; text: string; buttonId: string | null; isStaff: boolean; senderName: string | null; supportPhone: () => Promise<string | null>; log: Log }): Promise<boolean> {
  const a = parseVeidaConfirm(p.text, p.buttonId);
  if (a === "other" || (p.isStaff && !p.buttonId) || !(await tableReady())) return false;
  const tail = p.phoneKey.slice(-9);
  const [row] = await sql`SELECT * FROM event_outreach WHERE event_id = ${VEIDA_EVENT_ID} AND template = 'veida_details'
    AND split_part(phone_tail, ':', 1) = ${tail} AND sent_at IS NOT NULL ORDER BY sent_at DESC LIMIT 1`;
  if (!row) return false;
  if (!p.buttonId) {
    // Typed words count only as the first answer, and not while a newer question (companion) is open.
    if (row.replied_at) return false;
    const [open] = await sql`SELECT 1 AS x FROM event_outreach WHERE phone_tail = ${tail} AND updated_at > ${row.sent_at}
      AND (stage IN ('ask_companion', 'await_companion', 'join_companion') OR (status = 'sent' AND sent_at > ${row.sent_at})) LIMIT 1`;
    if (open) return false;
  }
  const meta = { outreachId: Number(row.id), eventId: VEIDA_EVENT_ID, veidaConfirm: a };
  const reply = async (t: string) => { const r = await sendWhatsApp(p.phoneKey, t); await p.log("out", t, OUTREACH_SENDER, "text", meta); return r; };
  await p.log("in", p.text || `[${p.buttonId}]`, row.name || p.senderName || "נרשם", p.buttonId ? "button" : "text", meta);
  const YES_TEXT = "תודה, ההגעה שלך אושרה ✓\nנתראה ביום שלישי (29.12) ב-18:45 באולם צהלה, משה סנה 199, רמת השרון.";
  const NO_TEXT = "תודה שעדכנת, ביטלנו את ההרשמה 🙏\nאם משהו ישתנה, אפשר ללחוץ שוב על \"מאשר/ת הגעה\" בהודעה הקודמת.";
  if (row.is_test) {
    await sql`UPDATE event_outreach SET replied_at = now(), updated_at = now() WHERE id = ${row.id}`;
    await reply(`(בדיקה, שום דבר לא השתנה במערכת)\n${a === "yes" ? YES_TEXT : NO_TEXT}`);
    return true;
  }
  const [att] = await sql`SELECT id, companion_of, declined_at FROM event_attendees WHERE event_id = ${VEIDA_EVENT_ID}
    AND right(regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g'), 9) = ${tail}
    ORDER BY (declined_at IS NULL) DESC, (companion_of IS NULL) DESC, id LIMIT 1`;
  // Gone from the list, or a companion the office turned down: a person should answer.
  if (!att || (a === "yes" && att.declined_at && att.companion_of && row.stage !== "cancelled")) {
    const to = await p.supportPhone();
    if (to) await sendWhatsApp(to, `⚠️ ${row.name || p.senderName || ""} (${row.phone}) השיב "${a === "yes" ? "מאשר הגעה" : "לא אוכל להגיע"}" לוועידה, אבל אין לו הרשמה פעילה. כדאי לבדוק.`);
    await reply(FORWARDED);
    return true;
  }
  const attId = Number(att.id);
  if (a === "yes") {
    // Restores them, and the companions that were cancelled together with them.
    if (att.declined_at) await sql`UPDATE event_attendees SET declined_at = NULL WHERE event_id = ${VEIDA_EVENT_ID}
      AND (id = ${attId} OR (companion_of = ${attId} AND declined_at = (SELECT declined_at FROM event_attendees WHERE id = ${attId})))`;
  } else {
    await sql`UPDATE event_attendees SET declined_at = now() WHERE event_id = ${VEIDA_EVENT_ID} AND (id = ${attId} OR companion_of = ${attId}) AND declined_at IS NULL`;
  }
  await sql`UPDATE event_outreach SET stage = ${a === "yes" ? "confirmed" : "cancelled"}, attendee_id = ${attId}, replied_at = now(), updated_at = now() WHERE id = ${row.id}`;
  if (!att.companion_of) await sql`UPDATE veida_invitees SET status = ${a === "yes" ? "confirmed" : "declined"}, updated_at = now()
    WHERE event_id = ${VEIDA_EVENT_ID} AND deleted_at IS NULL AND (attendee_id = ${attId} OR right(regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g'), 9) = ${tail})`.catch(() => {});
  await reply(a === "yes" ? YES_TEXT : NO_TEXT);
  return true;
}

/**
 * Registers the person behind an invitation row to its event (like a manual
 * add): confirmation to them, a WhatsApp note to the admins, the invitee
 * board updated. Returns null when it failed (they were told; support alerted).
 */
async function registerFromRow(row: any, p: { phoneKey: string; senderName: string | null; supportPhone: () => Promise<string | null>; log: Log },
  reply: (t: string) => Promise<any>, adminNote: string, role = ""): Promise<{ attendeeId: number; already: boolean } | null> {
  const name = (row.name && greetingName(row.first_name)) ? row.name : (p.senderName || row.name || "נרשם מוואטסאפ");
  try {
    const [res] = await sql`SELECT * FROM register_event_attendee(${row.event_id}, ${name}, ${row.phone}, '', 'whatsapp', null::uuid, null::jsonb, null::jsonb, 0, false)`;
    const attendeeId = Number(res.attendee_id);
    await sql`UPDATE event_outreach SET status = 'registered', attendee_id = ${attendeeId}, replied_at = now(), updated_at = now() WHERE id = ${row.id}`;
    if (row.invitee_id) await sql`UPDATE veida_invitees SET status = 'registered', attendee_id = COALESCE(attendee_id, ${attendeeId}), updated_at = now() WHERE id = ${row.invitee_id}`.catch(() => {});
    if (role && !res.already_registered) await sql`UPDATE event_attendees SET registration_answers = COALESCE(registration_answers, '{}'::jsonb) || ${JSON.stringify({ role_org: role, via: "whatsapp" })}::jsonb WHERE id = ${attendeeId}`.catch(() => {});
    if (!res.already_registered) {
      const ev = { id: row.event_id, name: row.event_name, date: row.event_date, time: row.event_time, location: row.event_location, page_design: row.page_design };
      const ok = await sendRegistrationConfirmation({ event: ev, attendeeId, name, phone: row.phone, guest: null, waitlisted: !!res.is_waitlisted, template: "outreach-confirmation" });
      await p.log("out", ok ? "[אישור הרשמה נשלח]" : "[אישור הרשמה נכשל]", OUTREACH_SENDER, "text", { outreachId: Number(row.id), attendeeId });
      await notifyManagersOfRegistration({ event: ev, attendeeId, answers: { name: `${name} (${adminNote})` }, guest: null });
    }
    return { attendeeId, already: !!res.already_registered };
  } catch (e) {
    console.error("[outreach] register failed", e instanceof Error ? e.message : e);
    await sql`UPDATE event_outreach SET last_error = ${"הרשמה נכשלה: " + String(e instanceof Error ? e.message : e).slice(0, 200)}, replied_at = now(), updated_at = now() WHERE id = ${row.id}`.catch(() => {});
    await reply("קיבלתי ✓ נרשום אותך ונשלח אישור בהקדם.");
    const to = await p.supportPhone();
    if (to) await sendWhatsApp(to, `⚠️ הרשמה מוואטסאפ נכשלה: ${name} (${row.phone}) ל${row.event_name}. צריך לרשום ידנית.`);
    return null;
  }
}

/** Stage join_companion: the answer to "alone or with a companion?" registers them. Returns true when handled. */
async function handleJoinCompanion(row: any, p: { phoneKey: string; text: string; buttonId: string | null; senderName: string | null; supportPhone: () => Promise<string | null>; log: Log }): Promise<boolean> {
  const who = row.name || p.senderName || "מוזמן";
  const meta = { outreachId: Number(row.id), eventId: Number(row.event_id) };
  const reply = async (t: string) => { const r = await sendWhatsApp(p.phoneKey, t); await p.log("out", t, OUTREACH_SENDER, "text", meta); return r; };
  const a = parseCompanionAnswer(p.text, p.buttonId);
  if (a === "other") {
    // Unclear answer: ask once more; after that "כן"/"לא" and questions go the regular way below.
    if (row.nudged_at || parseOutreachReply(p.text, p.buttonId) !== "other") return false;
    await p.log("in", p.text || `[${p.buttonId}]`, who, p.buttonId ? "button" : "text", meta);
    await sql`UPDATE event_outreach SET nudged_at = now(), updated_at = now() WHERE id = ${row.id}`;
    await reply("רק כדי להשלים את ההרשמה 🙂 תגיע לבד או עם מלווה?\nהשב *2* אם רק אתה, או *1* אם תגיע עם מלווה.");
    return true;
  }
  await p.log("in", p.text || `[${p.buttonId}]`, who, p.buttonId ? "button" : "text", meta);
  let role = "";
  if (row.invitee_id) { const [inv] = await sql`SELECT role FROM veida_invitees WHERE id = ${row.invitee_id}`.catch(() => [] as any[]); role = String(inv?.role || "").trim(); }
  const note = [role, "נרשם דרך הבוט", row.inviter ? `הזמין: ${row.inviter}` : "", a === "yes" ? "מבקש להביא מלווה" : ""].filter(Boolean).join(" · ");
  const r = await registerFromRow(row, p, reply, note, role);
  if (!r) { await sql`UPDATE event_outreach SET stage = 'done', updated_at = now() WHERE id = ${row.id}`.catch(() => {}); return true; }
  if (r.already) await reply(`אתה כבר רשום ✓ (מספר הרשמה ${regNo(r.attendeeId)})`);
  await sendVeidaCalendar(Number(row.id), p.phoneKey, p.log);
  if (a === "yes") {
    await sql`UPDATE event_outreach SET stage = 'await_companion', updated_at = now() WHERE id = ${row.id}`;
    await reply(COMPANION_ASK);
  } else {
    await sql`UPDATE event_outreach SET stage = 'done', updated_at = now() WHERE id = ${row.id}`;
    await reply("מעולה, נתראה בוועידה! 🙏");
  }
  return true;
}

/**
 * Handles the message when this phone has an open invitation. Returns true
 * when the message was handled here (the webhook stops), false to let the
 * regular flow continue (staff bot, event bot, leads).
 */
export async function handleOutreachReply(p: {
  phoneKey: string; text: string; buttonId: string | null; isStaff: boolean;
  senderName: string | null; supportPhone: () => Promise<string | null>; log: Log;
}): Promise<boolean> {
  if (!(await tableReady())) return false;
  const tail = p.phoneKey.slice(-9);
  const [row] = await sql`SELECT o.*, e.name AS event_name, e.date AS event_date, e.time AS event_time, e.location AS event_location, e.page_design
    FROM event_outreach o JOIN events e ON e.id = o.event_id
    WHERE o.phone_tail = ${tail} AND o.status IN ('sent', 'registered', 'declined') AND o.sent_at IS NOT NULL
    ORDER BY o.sent_at DESC LIMIT 1`;
  if (!row) return false;

  const answer = parseOutreachReply(p.text, p.buttonId);
  if (row.stage === "join_companion" && row.status === "sent" && !row.is_test) {
    if (await handleJoinCompanion(row, p)) return true;
  }
  if (row.stage === "ask_companion" || row.stage === "await_companion") {
    const replyC = async (text: string) => { const r = await sendWhatsApp(p.phoneKey, text); await p.log("out", text, OUTREACH_SENDER, "text", { outreachId: Number(row.id) }); return r; };
    if (await handleCompanionStage(row, p, replyC)) return true;
  }
  if (answer === "info") {
    await p.log("in", p.text || `[${p.buttonId}]`, row.name || p.senderName || "נמען", p.buttonId ? "button" : "text", { outreachId: Number(row.id), eventId: Number(row.event_id) });
    if (Number(row.event_id) !== JOIN_EVENT_ID) {
      const t = `📅 ${row.event_name}${row.event_location ? `\n📍 ${row.event_location}` : ""}`;
      await sendWhatsApp(p.phoneKey, t); await p.log("out", t, OUTREACH_SENDER, "text", { outreachId: Number(row.id) });
      return true;
    }
    await sendWhatsApp(p.phoneKey, JOIN_DETAILS);
    await p.log("out", JOIN_DETAILS, OUTREACH_SENDER, "text", { outreachId: Number(row.id) });
    if (row.status === "registered") return true;
    if (row.status !== "sent") await sql`UPDATE event_outreach SET status = 'sent', updated_at = now() WHERE id = ${row.id}`;
    await sendJoinButtons(p.phoneKey, "לרשום אותך? 🙂",
      [{ id: OUTREACH_YES, label: "✅ כן, לרשום אותי" }, { id: OUTREACH_NO, label: "לא הפעם" }],
      Number(row.id), p.log, "השב *1* לרישום, או *2* אם לא.");
    return true;
  }
  // After they answered, only a repeated yes/no is ours; anything else goes to the event bot / staff bot.
  if (row.status !== "sent" && answer === "other") return false;
  // Staff testing: free text still goes to their regular bot.
  if (p.isStaff && answer === "other") return false;

  const who = row.name || p.senderName || "";
  await p.log("in", p.text || `[${p.buttonId}]`, who || "נמען", p.buttonId ? "button" : "text", { outreachId: Number(row.id), eventId: Number(row.event_id) });
  const reply = async (text: string) => {
    const r = await sendWhatsApp(p.phoneKey, text);
    await p.log("out", text, OUTREACH_SENDER, "text", { outreachId: Number(row.id) });
    return r;
  };
  const first = greetingName(row.first_name);
  const veida = row.page_design === "veida";
  const place = veida ? "בוועידה" : "בכנס";

  if (answer === "yes") {
    if (row.status === "registered") { await reply(`אתה כבר רשום ✓${row.attendee_id ? ` (מספר הרשמה ${regNo(row.attendee_id)})` : ""}\nנתראה ${place}!`); return true; }
    if (row.is_test) {
      await sql`UPDATE event_outreach SET status = 'registered', replied_at = now(), updated_at = now() WHERE id = ${row.id}`;
      // Conference test: show the real confirmation the registrant would get (nothing is registered).
      if (veida && cloudEnabled()) {
        const origin = (process.env.NEXTAUTH_URL || "https://netivimportal.org").replace(/\/$/, "");
        const ev = { id: row.event_id, name: row.event_name, date: row.event_date, time: row.event_time, location: row.event_location };
        const t = await sendTemplate(p.phoneKey, "veida_registration_confirm", { headerImage: `${origin}/veida/registration-banner.jpg`, params: [first || "שלום", String(row.event_name), whenLine(ev as any) || "—", "בדיקה"] });
        await p.log("out", t.ok ? "[בדיקה: אישור הרשמה נשלח בתבנית]" : `[בדיקה: אישור הרשמה נכשל ${t.error || ""}]`, OUTREACH_SENDER, "text", { outreachId: Number(row.id) });
        await reply("✅ (בדיקה) זה האישור שהנרשם מקבל. לא נרשמת באמת, לא נשלחה התראה למנהלים, והסטטוס בדף לא השתנה.");
        await afterVeidaRsvp(Number(row.id), p.phoneKey, p.log);
        return true;
      }
      await reply(`✅ (בדיקה) כאן ${first || "הנמען"} נרשם לאירוע ומקבל אישור הרשמה עם מספר. לא נרשמת באמת ולא נשלחה התראה.`);
      return true;
    }
    const r = await registerFromRow(row, p, reply, "מהזמנה בוואטסאפ");
    if (r?.already) await reply(`אתה כבר רשום ✓ (מספר הרשמה ${regNo(r.attendeeId)})\nנתראה ${place}!`);
    else if (r && veida) await afterVeidaRsvp(Number(row.id), p.phoneKey, p.log);
    return true;
  }

  if (answer === "no") {
    if (row.status !== "declined") await sql`UPDATE event_outreach SET status = 'declined', replied_at = now(), updated_at = now() WHERE id = ${row.id}`;
    // Conference invitee board: "won't come".
    if (row.invitee_id && !row.is_test) await sql`UPDATE veida_invitees SET status = 'declined', updated_at = now() WHERE id = ${row.invitee_id}`.catch(() => {});
    await reply(DECLINED);
    return true;
  }

  // Something else while the invitation is open: one reminder, then hand questions to a person.
  if (!row.nudged_at) {
    await sql`UPDATE event_outreach SET nudged_at = now(), updated_at = now() WHERE id = ${row.id}`;
    await reply(nudge(veida));
    return true;
  }
  if (!row.forwarded_at || new Date(row.forwarded_at).getTime() < Date.now() - 6 * 3600e3) {
    await sql`UPDATE event_outreach SET forwarded_at = now(), updated_at = now() WHERE id = ${row.id}`;
    const to = await p.supportPhone();
    if (to) await sendWhatsApp(to, `💬 *הודעה ממוזמן ל${row.event_name}*\n👤 ${who} · ${row.phone}\n\n${String(p.text || "").slice(0, 800)}`);
    await reply(FORWARDED);
  }
  return true;
}
