// The "שותפי נתיבים" conversation: joining as a partner, information on the
// tracks (keyword search over the portal pages — no AI), referring a young
// man to the partner's coordinator, and the status of the partner's referrals.
// All I/O goes through PartnerDeps (partner-db.ts), so this file is unit-tested.
import type { Button, BotReply } from "./types";
import { parseLead } from "./parse";
import {
  partnerCommand, looksLikeLeadLine, validEmail, israeliMobile, cityIn, splitRoleOrg, plausibleName, parseAge,
  stageOf, STAGE_LABEL, type PartnerCommand,
} from "./partner-parse";
import { KB, answerQuestion, faqByIndex, trackBySlug, trackOverview, normalizeHe } from "@/lib/partner-kb/search";

export type ListRow = { id: string; title: string; description?: string };
export type PartnerReply = BotReply & { list?: { button: string; rows: ListRow[] } };

export type Partner = { id: number; name: string; role: string; org: string; city: string; email: string; phone: string; coordinatorId: number | null;
  /** Full access: invited to the Netivim conference, or approved by the coordinator. Otherwise waiting for the coordinator. */
  active: boolean };
export type Coordinator = { id: number; name: string; phone: string };
export type PartnerDraft = {
  join?: { name?: string; role?: string; org?: string; city?: string; address?: string; email?: string };
  ref?: { name?: string; phone?: string; city?: string; age?: number | null; notes?: string };
  track?: string;
  trackAt?: number;
};
export type PartnerSession = { state: string; draft: PartnerDraft; updatedAt: number } | null;
export type ReferralRow = { id: number; name: string; status: string; sfStatus: string | null; createdAt: string };

export interface PartnerDeps {
  now(): Date;
  getSession(): Promise<PartnerSession>;
  setSession(state: string, draft: PartnerDraft, contactId: number | null): Promise<void>;
  findPartner(): Promise<Partner | null>;
  /** The coordinator of a partner (by id), or for a city (by district). */
  coordinator(id: number | null, city?: string): Promise<Coordinator | null>;
  /** Netivim's own contact when there is no coordinator (the support number). */
  office(): Promise<{ name: string; phone: string }>;
  savePartner(p: Required<NonNullable<PartnerDraft["join"]>>): Promise<Partner>;
  /** The coordinator hears about a new partner — with an "approve" button when the partner is waiting for approval. */
  notifyNewPartner(p: Partner, c: Coordinator | null): Promise<void>;
  createReferral(p: Partner, r: Required<NonNullable<PartnerDraft["ref"]>>, coordinatorId: number | null): Promise<number>;
  notifyReferral(id: number, p: Partner, r: Required<NonNullable<PartnerDraft["ref"]>>, c: Coordinator | null): Promise<void>;
  listReferrals(partnerId: number): Promise<ReferralRow[]>;
  forwardQuestion(p: Partner, c: Coordinator | null, question: string): Promise<boolean>;
}

const FLOW_TTL_MS = 30 * 60 * 1000;
const TRACK_TTL_MS = 2 * 3600 * 1000;
const JOIN_STATES = new Set(["join_name", "join_role", "join_city", "join_email", "join_confirm"]);
const REF_STATES = new Set(["ref_name", "ref_phone", "ref_city", "ref_age", "ref_note", "ref_confirm"]);
export const isFlowState = (s: string | null | undefined) => !!s && (JOIN_STATES.has(s) || REF_STATES.has(s) || s === "tracks");

const B = {
  yes: { id: "p_yes", label: "✅ אישור" },
  send: { id: "p_yes", label: "✅ שלח לרכז" },
  edit: { id: "p_edit", label: "✏️ תיקון" },
  cancel: { id: "p_cancel", label: "ביטול" },
  skip: { id: "p_skip", label: "דלג" },
  menu: { id: "p_menu", label: "תפריט" },
  refer: { id: "p_refer", label: "להפנות בחור" },
  referMore: { id: "p_refer", label: "להפנות עוד בחור" },
  info: { id: "p_info", label: "מידע על המסלולים" },
  my: { id: "p_my", label: "הלידים שלי" },
} satisfies Record<string, Button>;

const BUTTON_COMMAND: Record<string, PartnerCommand> = {
  p_yes: "yes", p_edit: "edit", p_cancel: "cancel", p_skip: "skip", p_menu: "menu",
  p_refer: "refer", p_info: "info", p_my: "my_leads", p_coord: "coordinator",
};

const first = (n: string) => String(n || "").trim().split(/\s+/)[0] || "";
const phoneOut = (p: string) => String(p || "").replace(/^\+?972/, "0").replace(/^(\d{3})(\d{7})$/, "$1-$2");
const fmtDate = (iso: string) => { const d = new Date(iso); return isNaN(+d) ? "" : `${d.getDate()}.${d.getMonth() + 1}`; };

/** What the bot offers once access opens — shown to partners still waiting for their coordinator. */
export const CAPABILITIES = [
  "📚 מידע על כל המסלולים – ישיבות הסדר, מכינות, שירות קרבי ותומכ״ל, טכנולוגי, אקדמי ותיכוניות – ותשובות לשאלות",
  "🤝 הפניית בחורים לרכז שלך, ישר מהוואטסאפ",
  "📬 סטטוס ועדכונים על כל בחור שהפנית",
  "📞 קשר ישיר לרכז האזורי שלך",
].join("\n");

function pendingText(name: string, coord: Coordinator | null, office: { phone: string } | null, fresh: boolean) {
  return [
    fresh ? `הפרטים התקבלו ✓ תודה, ${first(name)}!` : `שלום ${first(name)} 🙂 ההצטרפות שלך ממתינה לרכז.`,
    coord ? `הרכז האזורי שלך, *${coord.name}*${coord.phone ? ` (${phoneOut(coord.phone)})` : ""}, ייצור איתך קשר בקרוב.`
      : `צוות נתיבים ייצור איתך קשר בקרוב${office?.phone ? ` (${phoneOut(office.phone)})` : ""}.`,
    "אחרי השיחה ייפתח לך הבוט, ותקבל כאן הודעה.",
    "",
    "*מה מחכה לך בבוט שותפי נתיבים:*",
    CAPABILITIES,
  ].join("\n");
}

export const MENU_TEXT = (name: string) => [
  `שלום${first(name) ? " " + first(name) : ""} 👋 כאן הבוט של *שותפי נתיבים*.`,
  "",
  "1️⃣ מידע על המסלולים",
  "2️⃣ להפנות בחור לרכז",
  "3️⃣ הלידים שלי – סטטוס",
  "4️⃣ הרכז שלי",
  "",
  "אפשר גם פשוט לכתוב שאלה, למשל: *כמה עולה ישיבת הסדר?*",
].join("\n");

function menuReply(name: string): PartnerReply {
  return {
    text: MENU_TEXT(name), numbered: true,
    list: { button: "תפריט", rows: [
      { id: "p_info", title: "מידע על המסלולים", description: "ישיבות הסדר, מכינות, שירות, טכנולוגי, אקדמי, תיכוניות" },
      { id: "p_refer", title: "להפנות בחור לרכז", description: "הפרטים עוברים לרכז שלך" },
      { id: "p_my", title: "הלידים שלי", description: "סטטוס הבחורים שהפנית" },
      { id: "p_coord", title: "הרכז שלי", description: "שם וטלפון" },
    ] },
  };
}

function tracksReply(): PartnerReply {
  const rows = KB.tracks.map(t => ({ id: `track:${t.slug}`, title: t.label.slice(0, 24), description: t.intro.slice(0, 72) }));
  return {
    text: ["על איזה מסלול?", "", ...KB.tracks.map((t, i) => `${i + 1}. ${t.label}`), "", "השב מספר, או כתוב שאלה חופשית."].join("\n"),
    numbered: true, list: { button: "בחירת מסלול", rows },
  };
}

function joinSummary(j: NonNullable<PartnerDraft["join"]>, phone: string) {
  return [
    "*הפרטים שלך:*",
    `👤 ${j.name}`,
    `💼 ${[j.role, j.org].filter(Boolean).join(", ") || "—"}`,
    `📍 ${j.address || j.city || "—"}`,
    `📧 ${j.email || "—"}`,
    `📞 ${phoneOut(phone)}`,
    "",
    "הפרטים נשמרים במערכת של נתיבים, כדי שהרכז האזורי יוכל ליצור איתך קשר. מדיניות הפרטיות: https://netivimportal.org/privacy",
    "",
    "הכל נכון?",
  ].join("\n");
}

function refSummary(r: NonNullable<PartnerDraft["ref"]>) {
  return [
    "*ההפניה:*",
    `👤 ${r.name}`,
    `📞 ${phoneOut(r.phone || "")}`,
    `📍 ${r.city || "—"}${r.age ? ` · בן ${r.age}` : ""}`,
    ...(r.notes ? [`📝 ${r.notes}`] : []),
    "",
    "בשליחה אתה מאשר שהבחור (או ההורה) יודע ומסכים שרכז של נתיבים ייצור איתו קשר.",
  ].join("\n");
}

/**
 * One incoming message from a partner (or from someone opening the join link).
 * Returns null when the message isn't for this bot (an unknown number that
 * isn't joining) — the caller then goes on to the other handlers.
 */
export async function handlePartnerTurn(
  deps: PartnerDeps,
  ctx: { phoneKey: string; senderName: string | null; joinText: boolean },
  input: { text: string; buttonId: string | null },
): Promise<PartnerReply[] | null> {
  const now = deps.now().getTime();
  const sess = await deps.getSession();
  const age = sess ? now - sess.updatedAt : Infinity;
  let state = sess && age < FLOW_TTL_MS ? sess.state : "idle";
  const draft: PartnerDraft = { ...(sess?.draft || {}) };
  if (draft.trackAt && now - draft.trackAt > TRACK_TTL_MS) { delete draft.track; delete draft.trackAt; }
  if (!isFlowState(state) && !["menu", "info", "idle"].includes(state)) state = "idle";
  const partner = await deps.findPartner();
  const text = String(input.text || "").trim();
  const buttonId = input.buttonId ? String(input.buttonId) : null;

  // Not a partner, not joining and not in the middle of joining → not ours.
  if (!partner && !ctx.joinText && !JOIN_STATES.has(state)) return null;

  const replies: PartnerReply[] = [];
  const say = (r: PartnerReply) => { replies.push(r); };
  const done = async () => { await deps.setSession(state, draft, partner?.id ?? null); return replies; };
  const go = (next: string, r: PartnerReply) => { state = next; say(r); };

  let cmd: PartnerCommand | null = buttonId && BUTTON_COMMAND[buttonId] ? BUTTON_COMMAND[buttonId]
    : partnerCommand(text, state === "menu" || state === "idle");
  const trackPick = buttonId?.match(/^track:([\w-]+)$/)?.[1]
    || (state === "tracks" && /^\d$/.test(text) ? KB.tracks[Number(text) - 1]?.slug : undefined);

  // ── the join link ──
  if (ctx.joinText && !JOIN_STATES.has(state)) {
    if (partner) {
      if (!partner.active) {
        const c = await deps.coordinator(partner.coordinatorId, partner.city);
        go("idle", { text: pendingText(partner.name, c, c ? null : await deps.office(), false) });
        return done();
      }
      say({ text: `אתה כבר חלק מקהילת שותפי נתיבים ✓` });
      go("menu", menuReply(partner.name));
      return done();
    }
    draft.join = {};
    const suggested = plausibleName(ctx.senderName || "") && /\s/.test(String(ctx.senderName).trim()) ? String(ctx.senderName).trim() : "";
    go("join_name", {
      text: "ברוך הבא לקהילת *שותפי נתיבים* 🤝\nכמה פרטים קצרים ונסיים (פחות מדקה).\n\nמה השם המלא שלך?",
      buttons: suggested ? [{ id: "p_name_ok", label: `כן, ${suggested}`.slice(0, 25) }, B.cancel] : [B.cancel],
    });
    return done();
  }

  if (cmd === "cancel") {
    delete draft.join; delete draft.ref;
    if (!partner || !partner.active) { state = "idle"; say({ text: partner ? "בוטל." : "בוטל. אפשר להצטרף בכל זמן דרך הקישור 🙂" }); return done(); }
    say({ text: "בוטל." });
    go("menu", menuReply(partner.name));
    return done();
  }

  // ── joining ──
  if (JOIN_STATES.has(state)) {
    const j = (draft.join ||= {});
    switch (state) {
      case "join_name": {
        const name = buttonId === "p_name_ok" ? String(ctx.senderName || "").trim() : text;
        if (!plausibleName(name)) { go("join_name", { text: "רק השם המלא, בבקשה 🙂 (למשל: *משה לוי*)", buttons: [B.cancel] }); return done(); }
        j.name = name.slice(0, 80);
        go("join_role", { text: `נעים מאוד, ${first(j.name)}!\nמה התפקיד שלך, ובאיזה מוסד או ארגון?\nלמשל: *רכז נוער, קהילת אור החיים*`, buttons: [B.cancel] });
        return done();
      }
      case "join_role": {
        if (text.length < 2 || buttonId) { go("join_role", { text: "מה התפקיד שלך, ובאיזה מוסד או ארגון?", buttons: [B.cancel] }); return done(); }
        Object.assign(j, splitRoleOrg(text));
        go("join_city", { text: "באיזו עיר אתה פועל? אפשר גם כתובת מלאה.", buttons: [B.cancel] });
        return done();
      }
      case "join_city": {
        if (text.length < 2 || buttonId) { go("join_city", { text: "באיזו עיר אתה פועל?", buttons: [B.cancel] }); return done(); }
        const city = cityIn(text) || (text.length <= 25 && !/\d/.test(text) ? text : "");
        j.city = city; j.address = text.slice(0, 200);
        go("join_email", { text: "מה כתובת המייל שלך?\nאם אין – לחץ *דלג*.", buttons: [B.skip, B.cancel] });
        return done();
      }
      case "join_email": {
        if (cmd === "skip") j.email = "";
        else if (validEmail(text)) j.email = text.trim().toLowerCase();
        else { go("join_email", { text: "נראה שהכתובת לא תקינה 🙂 כתוב שוב את המייל, או לחץ *דלג*.", buttons: [B.skip, B.cancel] }); return done(); }
        go("join_confirm", { text: joinSummary(j, ctx.phoneKey), buttons: [B.yes, B.edit, B.cancel] });
        return done();
      }
      case "join_confirm": {
        if (cmd === "edit") { draft.join = {}; go("join_name", { text: "בסדר, נתחיל מחדש.\nמה השם המלא שלך?", buttons: [B.cancel] }); return done(); }
        if (cmd !== "yes") { go("join_confirm", { text: "לאישור הפרטים לחץ *אישור*, לשינוי *תיקון*.", buttons: [B.yes, B.edit, B.cancel] }); return done(); }
        const saved = await deps.savePartner({ name: j.name || "", role: j.role || "", org: j.org || "", city: j.city || "", address: j.address || "", email: j.email || "" });
        const coord = await deps.coordinator(saved.coordinatorId, saved.city);
        await deps.notifyNewPartner(saved, coord);
        delete draft.join;
        const office = coord ? null : await deps.office();
        if (!saved.active) {
          await deps.setSession("idle", draft, saved.id);
          replies.push({ text: pendingText(saved.name, coord, office, true) });
          return replies;
        }
        say({ text: [
          `נרשמת לקהילת שותפי נתיבים ✓ ברוך הבא, ${first(saved.name)}!`,
          coord ? `הרכז האזורי שלך: *${coord.name}*${coord.phone ? ` – ${phoneOut(coord.phone)}` : ""}. הוא קיבל הודעה ויצור איתך קשר.`
            : `צוות נתיבים קיבל את הפרטים ויצור איתך קשר${office?.phone ? ` (${phoneOut(office.phone)})` : ""}.`,
          "",
          "מכאן אפשר לקבל מידע על המסלולים, להפנות בחורים ולעקוב אחריהם.",
        ].join("\n") });
        // From now on "partner" is the saved row.
        await deps.setSession("menu", draft, saved.id);
        replies.push(menuReply(saved.name));
        return replies;
      }
    }
  }
  if (!partner) return null;

  // ── waiting for the coordinator: no tools yet, just what's coming ──
  if (!partner.active) {
    if (/^(תודה|תודה רבה|אוקי|ok|סבבה|מעולה|👍|🙏)$/i.test(text)) return done();
    const c = await deps.coordinator(partner.coordinatorId, partner.city);
    go("idle", { text: pendingText(partner.name, c, c ? null : await deps.office(), false) });
    return done();
  }

  // ── referring a young man ──
  const coordOf = () => deps.coordinator(partner.coordinatorId, partner.city);
  const askRefNext = (r: NonNullable<PartnerDraft["ref"]>) => {
    if (!r.name) return go("ref_name", { text: "מה השם המלא של הבחור?", buttons: [B.cancel] });
    if (!r.phone) return go("ref_phone", { text: `מה מספר הטלפון של ${first(r.name)} (או של ההורה)?`, buttons: [B.cancel] });
    if (!r.city) return go("ref_city", { text: "מאיזו עיר הוא?", buttons: [B.cancel] });
    if (r.age === undefined) return go("ref_age", { text: "בן כמה הוא?", buttons: [B.skip, B.cancel] });
    if (r.notes === undefined) return go("ref_note", { text: "משהו שחשוב שהרכז ידע? למשל מה הוא מחפש, או מתי נוח לדבר.", buttons: [B.skip, B.cancel] });
    return go("ref_confirm", { text: refSummary(r), buttons: [B.send, B.edit, B.cancel] });
  };

  if (REF_STATES.has(state)) {
    const r = (draft.ref ||= {});
    switch (state) {
      case "ref_name":
        if (!plausibleName(text)) { go("ref_name", { text: "רק השם, בבקשה (למשל: *יוסי כהן*).", buttons: [B.cancel] }); return done(); }
        r.name = text.slice(0, 80); askRefNext(r); return done();
      case "ref_phone": {
        const p = israeliMobile(text);
        if (!p) { go("ref_phone", { text: "צריך מספר נייד, למשל *050-1234567*.", buttons: [B.cancel] }); return done(); }
        r.phone = p; askRefNext(r); return done();
      }
      case "ref_city":
        if (text.length < 2 || buttonId) { go("ref_city", { text: "מאיזו עיר הוא?", buttons: [B.cancel] }); return done(); }
        r.city = (cityIn(text) || text).slice(0, 60); askRefNext(r); return done();
      case "ref_age":
        if (cmd === "skip") r.age = null;
        else { const a = parseAge(text); if (a === null) { go("ref_age", { text: "רק המספר (למשל *18*), או *דלג*.", buttons: [B.skip, B.cancel] }); return done(); } r.age = a; }
        askRefNext(r); return done();
      case "ref_note":
        r.notes = cmd === "skip" ? "" : text.slice(0, 600); askRefNext(r); return done();
      case "ref_confirm": {
        if (cmd === "edit") { draft.ref = {}; askRefNext(draft.ref); return done(); }
        if (cmd !== "yes") { go("ref_confirm", { text: "לשליחה לחץ *שלח לרכז*, לשינוי *תיקון*.", buttons: [B.send, B.edit, B.cancel] }); return done(); }
        const full = { name: r.name || "", phone: r.phone || "", city: r.city || "", age: r.age ?? null, notes: r.notes || "" };
        const coord = await coordOf() || await deps.coordinator(null, full.city);
        const id = await deps.createReferral(partner, full, coord?.id ?? null);
        await deps.notifyReferral(id, partner, full, coord);
        delete draft.ref;
        const office = coord ? null : await deps.office();
        go("menu", {
          text: [
            coord ? `✅ ההפניה של *${full.name}* עברה לרכז שלך, *${coord.name}*${coord.phone ? ` – ${phoneOut(coord.phone)}` : ""}.`
              : `✅ ההפניה של *${full.name}* עברה לצוות נתיבים${office?.phone ? ` (${phoneOut(office.phone)})` : ""}.`,
            "אפשר ליצור איתו קשר בכל זמן.",
            "עדכונים על הסטטוס יגיעו אליך לכאן, ותמיד אפשר לכתוב *הלידים שלי*.",
          ].join("\n"),
          buttons: [B.referMore, B.my, B.menu],
        });
        return done();
      }
    }
  }

  // ── commands ──
  if (trackPick) {
    const t = trackBySlug(trackPick);
    if (t) { draft.track = t.slug; draft.trackAt = now; go("info", { text: trackOverview(t) }); return done(); }
  }
  if (state === "info" && draft.track && /^\d$/.test(text)) {
    const a = faqByIndex(draft.track, Number(text));
    if (a) { go("info", { text: a }); return done(); }
  }
  if (cmd === "menu" || cmd === "help") { go("menu", menuReply(partner.name)); return done(); }
  if (cmd === "info") { go("tracks", tracksReply()); return done(); }
  if (cmd === "refer") { draft.ref = {}; askRefNext(draft.ref); return done(); }
  if (cmd === "my_leads") {
    const rows = await deps.listReferrals(partner.id);
    if (!rows.length) { go("menu", { text: "עוד לא הפנית בחורים דרך הבוט.\nרוצה להפנות עכשיו?", buttons: [B.refer, B.menu] }); return done(); }
    const lines = rows.slice(0, 15).map((r, i) => `${i + 1}. *${r.name}* – ${STAGE_LABEL[stageOf(r.status, r.sfStatus)]}${fmtDate(r.createdAt) ? ` (${fmtDate(r.createdAt)})` : ""}`);
    go("menu", { text: [`*הבחורים שהפנית* (${rows.length}):`, ...lines, rows.length > 15 ? `ועוד ${rows.length - 15}…` : "", "", "כשהסטטוס משתנה, תקבל עדכון לכאן."].filter(Boolean).join("\n"), buttons: [B.referMore, B.menu] });
    return done();
  }
  if (cmd === "coordinator") {
    const c = await coordOf();
    const o = c ? null : await deps.office();
    go("menu", { text: c ? `הרכז שלך: *${c.name}*${c.phone ? `\n📞 ${phoneOut(c.phone)}` : ""}\nאפשר לכתוב לו או להתקשר בכל זמן.`
      : `עוד לא שויך לך רכז באזור. אפשר לפנות לצוות נתיבים${o?.phone ? `: 📞 ${phoneOut(o.phone)}` : "."}`, buttons: [B.menu] });
    return done();
  }
  if (cmd === "yes" || cmd === "edit" || cmd === "skip") { go("menu", menuReply(partner.name)); return done(); }
  if (buttonId) { say({ text: "הכפתור הזה כבר לא פעיל 🙂" }); go("menu", menuReply(partner.name)); return done(); }

  // A lead written in one line ("ליד: יוסי כהן 050-1234567 בן 18 מאלעד").
  if (looksLikeLeadLine(text)) {
    const p = parseLead(text.replace(/^\s*(ליד|הפניה)\s*[:：-]\s*/, "")).lead;
    draft.ref = { name: p.name || undefined, phone: israeliMobile(p.phone || "") || undefined, city: p.city || undefined, age: p.age ?? undefined, notes: p.notes || undefined };
    askRefNext(draft.ref);
    return done();
  }

  // ── a free question → the portal material ──
  const words = normalizeHe(text).split(" ").filter(Boolean);
  if (!words.length || (words.length === 1 && words[0].length < 3)) { go("menu", menuReply(partner.name)); return done(); }
  if (/^(תודה|תודה רבה|תודה לך|אחלה|מעולה|סבבה|אוקי|ok|יופי)$/.test(words.join(" "))) return done();
  const ans = answerQuestion(text, draft.track);
  if (ans) {
    draft.track = ans.track; draft.trackAt = now;
    go("info", { text: `${ans.text}\n\n_לתפריט כתוב *תפריט*_` });
    return done();
  }
  const coord = await coordOf();
  const sent = await deps.forwardQuestion(partner, coord, text);
  go("menu", {
    text: sent
      ? `לא מצאתי על זה תשובה בחומר שלנו 🙏\nהעברתי את השאלה ל${coord ? `רכז שלך, *${coord.name}*` : "צוות נתיבים"}, והוא יחזור אליך.`
      : "לא מצאתי על זה תשובה בחומר שלנו 🙏 אפשר לפנות לרכז שלך – כתוב *הרכז שלי*.",
    buttons: [B.info, B.menu],
  });
  return done();
}
