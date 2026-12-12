import { normalize } from "./parse";

/**
 * Event outreach (personal WhatsApp invitation with "register me" buttons).
 * Pure helpers — no I/O, unit-tested.
 */

export const OUTREACH_YES = "outreach_yes";
export const OUTREACH_NO = "outreach_no";

export type OutreachAnswer = "yes" | "no" | "other";

const YES = new Set(["אגיע", "אגיע בעזרת השם", "אגיע בעזרת ה", "אגיע בעזה", "אגיע בעזהי", "אני אגיע", "מגיע", "אני מגיע", "נגיע","1", "כן", "כן כן", "אישור", "מאשר", "מאשרת", "מאושר", "רשמו אותי", "תרשמו אותי", "תרשום אותי", "רשום אותי", "רשמי אותי", "כן תודה", "בטח", "אשמח", "כן אשמח", "yes", "ok", "אוקיי", "אוקי"]);
const NO = new Set(["לא אוכל להגיע", "לא אוכל", "לא אגיע", "לא מגיע", "לא נוכל להגיע", "לצערי לא אוכל להגיע", "2", "לא", "לא תודה", "לא רלוונטי", "לא מעוניין", "לא מעונין", "לא מתאים", "no", "לא כרגע"]);

/** A reply to the invitation: a tapped button, or a typed 1/2/כן/לא. Anything else is "other". */
export function parseOutreachReply(text: string | null | undefined, buttonId?: string | null): OutreachAnswer {
  if (buttonId === OUTREACH_YES) return "yes";
  if (buttonId === OUTREACH_NO) return "no";
  const t = normalize(text || "").replace(/[.!,?׳"']+/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  if (!t) return "other";
  if (YES.has(t)) return "yes";
  if (NO.has(t)) return "no";
  return "other";
}

/** First name for the greeting; empty when the stored "name" isn't really a name. */
export function greetingName(firstName: string | null | undefined): string {
  const f = String(firstName || "").trim();
  return f && f !== "?" ? f : "";
}
