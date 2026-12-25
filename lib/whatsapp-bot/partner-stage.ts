// Dependency-free on purpose: the Netlify function partner-updates imports it.

/** The stage a partner sees for a lead they referred — general steps only, nothing personal. */
export type PartnerStage = "pending" | "rejected" | "received" | "advising" | "referred" | "placed" | "paused";
export const STAGE_LABEL: Record<PartnerStage, string> = {
  pending: "⏳ ממתין לרכז",
  rejected: "✖️ לא רלוונטי כרגע",
  received: "📥 נקלט, ממתין ליועץ",
  advising: "💬 בתהליך ייעוץ",
  referred: "🧭 הופנה למסגרת",
  placed: "🎉 השתלב במסגרת",
  paused: "⏸️ התהליך מושהה",
};

/** Referral row + its lead's Salesforce status → the partner's stage. */
export function stageOf(refStatus: string, sfStatus: string | null | undefined): PartnerStage {
  if (refStatus === "pending") return "pending";
  if (refStatus === "rejected") return "rejected";
  const s = String(sfStatus || "");
  if (/(התקבל|נכנס|שובץ|השתלב)/.test(s)) return "placed";
  if (/הופנה/.test(s)) return "referred";
  if (/(ייעוץ|יעוץ|בטיפול)/.test(s)) return "advising";
  if (/(לא פעיל|מושהה|סגור)/.test(s)) return "paused";
  return "received";
}
