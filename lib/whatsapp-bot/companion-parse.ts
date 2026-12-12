import { normalize } from "./parse";

/**
 * Companion request after a WhatsApp RSVP to the conference. Pure helpers — no I/O, unit-tested.
 */
export const COMPANION_YES = "companion_yes";
export const COMPANION_NO = "companion_no";

export type CompanionAnswer = "yes" | "no" | "other";

const YES = new Set(["1", "כן", "עם מלווה", "כן עם מלווה", "מלווה", "יש", "יש מלווה", "כן יש"]);
const NO = new Set(["2", "לא", "רק אני", "לבד", "בלי מלווה", "אין", "אין מלווה", "לא תודה"]);

export function parseCompanionAnswer(text: string | null | undefined, buttonId?: string | null): CompanionAnswer {
  if (buttonId === COMPANION_YES) return "yes";
  if (buttonId === COMPANION_NO) return "no";
  const t = normalize(text || "").replace(/[.!,?׳"']+/g, "").replace(/\s+/g, " ").trim();
  if (YES.has(t)) return "yes";
  if (NO.has(t)) return "no";
  return "other";
}

const PHONE = /(?:\+?972[\s-]?|0)5\d(?:[\s-]?\d){7}/;

/** "ישראל ישראלי, רכז נוער, 050-1234567" (any order of lines/commas) → parts; null when there's no name or no mobile. */
export function parseCompanionDetails(raw: string | null | undefined): { name: string; role: string; phone: string } | null {
  const text = String(raw || "");
  const m = text.match(PHONE);
  if (!m) return null;
  let d = m[0].replace(/\D/g, "");
  if (d.startsWith("972")) d = "0" + d.slice(3);
  if (!/^05\d{8}$/.test(d)) return null;
  const parts = text.replace(m[0], "\n")
    .split(/[\n,;|]+/)
    .map(s => s.replace(/^\s*(שם( מלא)?|תפקיד|טלפון|נייד|מס(פר)?( טלפון)?)\s*[:\-–]\s*/, "").replace(/^[\s\-–•*]+|[\s\-–•*.]+$/g, "").trim())
    .filter(Boolean);
  if (!parts.length) return null;
  const name = parts[0].slice(0, 80);
  if (!/[א-תa-zA-Z]/.test(name)) return null;
  return { name, role: parts.slice(1).join(", ").slice(0, 120), phone: d };
}
