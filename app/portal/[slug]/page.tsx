import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { PORTAL_SECTIONS, findSection } from "../sections"

export const dynamicParams = false

export function generateStaticParams() {
  return PORTAL_SECTIONS.map(s => ({ slug: s.slug }))
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params
  const section = findSection(slug)
  return { title: section ? `${section.title} | פורטל נתיבים` : "פורטל נתיבים" }
}

export default async function PortalSectionPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const section = findSection(slug)
  if (!section) notFound()

  // Placeholder — design and content will be added per section later.
  return (
    <main style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
      <h1 style={{ fontSize: 32, fontWeight: 700 }}>{section.title}</h1>
    </main>
  )
}
