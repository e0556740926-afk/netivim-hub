// Portal sections — one public page per track. The page itself is content/portal/<slug>.html.
// These addresses are printed as QR codes: never rename a slug.
export const PORTAL_SECTIONS = [
  { slug: "yeshivot-tichoniot", title: "ישיבות תיכוניות", interest: "training" },
  { slug: "mechinot", title: "מכינות", interest: "training" },
  { slug: "yeshivot-hesder", title: "ישיבות הסדר", interest: "training" },
  { slug: "sherut", title: "שירות", interest: "military" },
  { slug: "sherut-technologi", title: "שירות טכנולוגי", interest: "military" },
  { slug: "sherut-akademi", title: "שירות אקדמי", interest: "military" },
] as const

export type PortalSlug = (typeof PORTAL_SECTIONS)[number]["slug"]

export function findSection(slug: string) {
  return PORTAL_SECTIONS.find(s => s.slug === slug)
}
