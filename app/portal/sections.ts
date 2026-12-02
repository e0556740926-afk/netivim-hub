// Portal sections — one public page per track. Content and design come later.
export const PORTAL_SECTIONS = [
  { slug: "yeshivot-tichoniot", title: "ישיבות תיכוניות" },
  { slug: "mechinot", title: "מכינות" },
  { slug: "yeshivot-hesder", title: "ישיבות הסדר" },
  { slug: "sherut", title: "שירות" },
  { slug: "sherut-technologi", title: "שירות טכנולוגי" },
  { slug: "sherut-akademi", title: "שירות אקדמי" },
] as const

export type PortalSlug = (typeof PORTAL_SECTIONS)[number]["slug"]

export function findSection(slug: string) {
  return PORTAL_SECTIONS.find(s => s.slug === slug)
}
