import sql from "@/lib/db";
import { findSection } from "@/app/portal/sections";

/** First line of a portal lead's notes; also its Salesforce campaign. */
export const portalCampaign = (title: string) => `פורטל: ${title}`;

/** The campaign of a saved portal lead (for a re-send to Salesforce), read back from its notes. */
export function campaignFromNotes(notes?: string | null): string {
  return /^(פורטל: [^\n]{1,60})/.exec(String(notes || ""))?.[1]?.trim() || "";
}

const text = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * Turns the public portal form into a lead for createLead(). Only the fields
 * below are read: a visitor can't set an owner, a coordinator or a source.
 */
export function buildPortalLead(d: any): { error: string } | { lead: any; marketing: boolean } {
  const section = findSection(String(d?.portal_slug || ""));
  if (!section) return { error: "העמוד לא נמצא" };
  const name = text(d.name, 80);
  const digits = String(d.phone || "").replace(/\D/g, "").replace(/^972/, "0");
  if (name.length < 2) return { error: "חסר שם, כדי שנדע למי לחזור." };
  if (!/^0\d{8,9}$/.test(digits)) return { error: "מספר הטלפון לא נראה שלם. אפשר לבדוק אותו שוב?" };
  const n = parseInt(String(d.age ?? ""), 10);
  const age = n >= 10 && n <= 99 ? n : null;
  const isParent = d.is_parent === true;
  const picked = (Array.isArray(d.picked) ? d.picked : []).slice(0, 12).map((x: unknown) => text(x, 60)).filter(Boolean);
  const campaign = portalCampaign(section.title);
  const notes = [
    campaign,
    picked.length ? `מתעניינים ב: ${picked.join(", ")}` : "",
    text(d.quiz, 300),
    isParent ? "הפונה הוא הורה, והגיל הוא של הבן." : "",
  ].filter(Boolean).join("\n");
  return {
    lead: { name, phone: digits, age, is_parent: isParent, notes, campaign, source: "link", interest: section.interest,
      coordinator_id: null, owner_name: "", event_id: null },
    marketing: d.marketing_opt_in === true && !(age !== null && age < 18 && !isParent),
  };
}

/** "פורטל נתיבים" + "טופס באתר" in the leads screen. Best-effort: a lead is saved even without them. */
export async function portalLeadSource(): Promise<{ lead_source_id?: number; arrival_channel_id?: number }> {
  try {
    const [[src], [ch]] = await Promise.all([
      sql`SELECT id FROM lead_sources WHERE slug = 'portal' LIMIT 1`,
      sql`SELECT id FROM arrival_channels WHERE label = 'טופס באתר' LIMIT 1`,
    ]);
    return { lead_source_id: src ? Number(src.id) : undefined, arrival_channel_id: ch ? Number(ch.id) : undefined };
  } catch (e) { console.error("[portal lead source]", e); return {}; }
}
