// Pure helpers of the "שותפי נתיבים" bot (partners: youth coordinators,
// rabbis, educators who refer young men to Netivim). No I/O — unit-tested.
import { normalize } from "./parse";
import { KNOWN_CITIES, districtForCity } from "@/lib/districts";

/** The prefilled text of the public join link (wa.me/972559647983?text=…). */
export const PARTNER_JOIN_PREFILL = "שלום, אני רוצה להצטרף לקהילת שותפי נתיבים";
export const PARTNER_SENDER = "בוט שותפים";

/** The join link's text, also when edited a bit ("היי, אשמח להצטרף לשותפי נתיבים"). */
export function isPartnerJoinText(text: string | null | undefined): boolean {
  const t = normalize(text || "").replace(/[.!,?׳"']+/g, " ").replace(/\s+/g, " ").trim();
  return t.length <= 120 && /שותפ(י|ים|ות)?/.test(t) && /(להצטרף|הצטרפות|מצטרף|להירשם|הרשמה|רוצה|אשמח|מעוניין)/.test(t);
}

const clean = (s: string) => normalize(s).replace(/[.!?׳"']+/g, "").replace(/\s+/g, " ").trim();

export type PartnerCommand = "menu" | "info" | "refer" | "my_leads" | "coordinator" | "cancel" | "skip" | "yes" | "edit" | "help";

/** Fixed words and menu digits. Digits only mean menu items when `menuOpen` (otherwise they may be an FAQ number or an age). */
export function partnerCommand(text: string, menuOpen = false): PartnerCommand | null {
  const t = clean(text);
  if (!t) return null;
  if (/^(תפריט|היי|הי|שלום|שלום לך|בוקר טוב|ערב טוב|צהריים טובים|start|שותפים|0)$/.test(t)) return "menu";
  if (/^(ביטול|בטל|לבטל|עצור)$/.test(t)) return "cancel";
  if (/^(דלג|לדלג|אין|אין לי|לא יודע|לא ידוע|-)$/.test(t)) return "skip";
  if (/^(כן|אישור|מאשר|מאשרת|שלח|שלחו|נכון|כן נכון|אשר)$/.test(t)) return "yes";
  if (/^(תיקון|לתקן|תקן|שינוי|לא נכון)$/.test(t)) return "edit";
  if (/^(עזרה|help|\?)$/.test(t)) return "help";
  if (/^(הלידים שלי|הבחורים שלי|ההפניות שלי|סטטוס|סטטוסים|מה המצב|מצב הלידים|עדכון|עדכונים)$/.test(t)) return "my_leads";
  if (/^(הרכז שלי|רכז|מי הרכז שלי|הרכז|ליצור קשר עם הרכז)$/.test(t)) return "coordinator";
  if (/^(מידע|מסלולים|מידע על המסלולים|המסלולים)$/.test(t)) return "info";
  if (/^(ליד|ליד חדש|להפנות|הפניה|הפניה חדשה|להכניס ליד|בחור חדש|יש לי בחור|הפנה בחור|להפנות בחור)$/.test(t)) return "refer";
  if (menuOpen) {
    if (t === "1") return "info";
    if (t === "2") return "refer";
    if (t === "3") return "my_leads";
    if (t === "4") return "coordinator";
  }
  return null;
}

/** A lead written in one line: "ליד: יוסי כהן 050-1234567 בן 18 מאלעד". */
export const looksLikeLeadLine = (text: string) => /^\s*(ליד|הפניה)\s*[:：-]/.test(text);

export function validEmail(s: string): boolean {
  return /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(String(s || "").trim());
}

/** 05X-XXXXXXX anywhere in the text → 05XXXXXXXX. */
export function israeliMobile(s: string): string {
  const d = String(s || "").replace(/[^\d+]/g, "").replace(/^\+?972/, "0");
  return /^05\d{8}$/.test(d) ? d : "";
}

const normCity = (s: string) => normalize(s).replace(/["״׳']/g, "").replace(/\s+/g, " ").trim();
/** The first known city named in a free answer ("רחוב רבי עקיבא 10, בני ברק" → בני ברק). */
export function cityIn(text: string, cities: string[] = KNOWN_CITIES): string {
  const t = " " + normCity(text).replace(/[,.;:()]/g, " ").replace(/\s+/g, " ") + " ";
  const sorted = [...cities].sort((a, b) => b.length - a.length);
  for (const c of sorted) {
    const n = normCity(c);
    if (new RegExp(`[\\sבמל]${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s`).test(t)) return c;
  }
  return "";
}

/** Coordinator area ("רכז קהילות דרום" / "צפון") → district key. */
export function districtOfArea(area: string): string {
  const a = normalize(area || "");
  if (/ירושלים/.test(a)) return "jerusalem";
  if (/דרום/.test(a)) return "south";
  if (/צפון/.test(a)) return "north";
  if (/מרכז/.test(a)) return "center";
  return "";
}

/** Which coordinator a city belongs to, by district (null = none for that district). */
export function coordinatorForCity<T extends { id: number; area: string }>(city: string, coordinators: T[]): T | null {
  const d = districtForCity(city);
  if (!d) return null;
  return coordinators.find(c => districtOfArea(c.area) === d) || null;
}

/** "רכז נוער, ישיבת אור החיים" → role + organisation. */
export function splitRoleOrg(text: string): { role: string; org: string } {
  const t = String(text || "").trim().replace(/\s+/g, " ").slice(0, 300);
  const m = t.match(/^(.+?)\s*(?:,|\s-\s|–|\bב(?=ישיבת|ישיבה|מוסד|ארגון|עמותת|תלמוד|קהילת|בית))\s*(.+)$/);
  if (m) return { role: m[1].trim(), org: m[2].trim() };
  return { role: t, org: "" };
}

/** A name answer: two words or more, letters only. */
export function plausibleName(s: string): boolean {
  const t = String(s || "").trim();
  return t.length >= 2 && t.length <= 80 && /^[\p{L}'׳"״\- ]+$/u.test(t);
}

export function parseAge(s: string): number | null {
  const m = String(s || "").match(/\d{1,2}(?:[.,]5)?/);
  if (!m) return null;
  const n = Math.round(Number(m[0].replace(",", ".")));
  return n >= 10 && n <= 60 ? n : null;
}

export { stageOf, STAGE_LABEL, type PartnerStage } from "./partner-stage";

/** The coordinator's answer to a referral: a tapped button (pref_ok:12 / pref_no:12) or "אשר 12" / "לא רלוונטי 12". */
export function referralDecision(text: string | null | undefined, buttonId?: string | null): { ok: boolean; id: number } | null {
  const b = String(buttonId || "").match(/^pref_(ok|no):(\d+)$/);
  if (b) return { ok: b[1] === "ok", id: Number(b[2]) };
  const t = clean(text || "");
  const m = t.match(/^(אשר|אישור|מאשר|הכנס|לא רלוונטי|דחה|לא)\s*(?:הפניה|ליד)?\s*#?(\d{1,7})$/);
  if (m) return { ok: !/^(לא|דחה)/.test(m[1]), id: Number(m[2]) };
  return null;
}

/** The coordinator approving a waiting partner: a tapped button (pp_ok:45) or "אשר שותף 45". */
export function partnerApproval(text: string | null | undefined, buttonId?: string | null): { id: number } | null {
  const b = String(buttonId || "").match(/^pp_ok:(\d+)$/);
  if (b) return { id: Number(b[1]) };
  const m = clean(text || "").match(/^(?:אשר|אישור|מאשר)\s+שותף\s*#?(\d{1,7})$/);
  return m ? { id: Number(m[1]) } : null;
}
