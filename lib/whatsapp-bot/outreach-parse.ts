import { normalize } from "./parse";
import { VEIDA_JOIN_PREFILL } from "@/lib/veida";

/**
 * Event outreach (personal WhatsApp invitation with "register me" buttons).
 * Pure helpers — no I/O, unit-tested.
 */

export const OUTREACH_YES = "outreach_yes";
export const OUTREACH_NO = "outreach_no";
export const OUTREACH_INFO = "outreach_info";

export type OutreachAnswer = "yes" | "no" | "info" | "other";

/**
 * The public "join" link (wa.me/...?text=JOIN_PREFILL) for the academy exposure day.
 * Anyone who opens it lands in the bot with this text already typed.
 */
export const JOIN_PREFILL = "היי, אשמח לשמוע על יום החשיפה לאקדמיה 🎓";
/** True for the join link's prefilled text (also when lightly edited before sending). */
export function isJoinLinkText(text: string | null | undefined): boolean {
  const t = normalize(text || "").replace(/[.!,?׳"'🎓]+/gu, " ").replace(/\s+/g, " ").trim();
  return t.length <= 80 && /יום ה?חשיפה/.test(t) && /(אשמח|לשמוע|הרשמה|להירשם|פרטים|מעוניין)/.test(t);
}
/** True for the conference bot link's prefilled text (VEIDA_JOIN_PREFILL, also lightly edited). */
export function isVeidaJoinText(text: string | null | undefined): boolean {
  const raw = normalize(text || "");
  if (raw === normalize(VEIDA_JOIN_PREFILL)) return true;
  const t = raw.replace(/[.!,?׳"']+/g, " ").replace(/\s+/g, " ").trim();
  if (/(לבטל|ביטול|מבטל|לא רוצה|לא אוכל|איפה|מתי|כתובת)/.test(t)) return false;
  return t.length <= 80 && /ו?ועיד(ת|ה)/.test(t) && /(להירשם|הרשמה|לרשום|רוצה|אשמח|מעוניין)/.test(t);
}
const INFO = new Set(["פרטים", "פרטים נוספים", "עוד פרטים", "מידע", "מידע נוסף"]);

const YES = new Set(["אגיע", "אגיע בעזרת השם", "אגיע בעזרת ה", "אגיע בעזה", "אגיע בעזהי", "אני אגיע", "מגיע", "אני מגיע", "נגיע","1", "כן", "כן כן", "אישור", "מאשר", "מאשרת", "מאושר", "רשמו אותי", "תרשמו אותי", "תרשום אותי", "רשום אותי", "רשמי אותי", "כן תודה", "בטח", "אשמח", "כן אשמח", "yes", "ok", "אוקיי", "אוקי"]);
const NO = new Set(["לא אוכל להגיע", "לא אוכל", "לא אגיע", "לא מגיע", "לא נוכל להגיע", "לצערי לא אוכל להגיע", "2", "לא", "לא תודה", "לא רלוונטי", "לא מעוניין", "לא מעונין", "לא מתאים", "no", "לא כרגע"]);

/** A reply to the invitation: a tapped button, or a typed 1/2/כן/לא. Anything else is "other". */
export function parseOutreachReply(text: string | null | undefined, buttonId?: string | null): OutreachAnswer {
  if (buttonId === OUTREACH_YES) return "yes";
  if (buttonId === OUTREACH_NO) return "no";
  if (buttonId === OUTREACH_INFO) return "info";
  const t = normalize(text || "").replace(/[.!,?׳"']+/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  if (!t) return "other";
  if (YES.has(t)) return "yes";
  if (NO.has(t)) return "no";
  if (INFO.has(t)) return "info";
  return "other";
}

/** First name for the greeting; empty when the stored "name" isn't really a name. */
export function greetingName(firstName: string | null | undefined): string {
  const f = String(firstName || "").trim();
  return f && f !== "?" ? f : "";
}
