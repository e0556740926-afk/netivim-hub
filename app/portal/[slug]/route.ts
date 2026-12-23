import { readFile } from "node:fs/promises"
import path from "node:path"
import { NextResponse } from "next/server"
import { CONSENT_TEXTS, POLICY_PATH } from "@/lib/privacy-texts"
import { PORTAL_SECTIONS, findSection } from "../sections"

// Each portal page is one hand-designed HTML document in content/portal.
// Pre-rendered at build time; the shared lead form is inserted here so all
// six pages always send to the same place.
export const dynamic = "force-static"
export const dynamicParams = false

export function generateStaticParams() {
  return PORTAL_SECTIONS.map(s => ({ slug: s.slug }))
}

const read = (name: string) => readFile(path.join(process.cwd(), "content/portal", name), "utf8")

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  if (!findSection(slug)) return new NextResponse("Not found", { status: 404 })
  const [page, consent, script] = await Promise.all([read(`${slug}.html`), read("_consent.html"), read("_form.js")])
  // The wording comes from lib/privacy-texts (versioned); the browser fills in the organisation details.
  const notice = CONSENT_TEXTS.lead_notice.text
    .replace("{org}", '<span id="pfo">נתיבים — מרכז הכוון</span>')
    .replace("{email}", '<span id="pfe"> בפנייה אלינו</span>')
  const block = consent
    .replace("{{MARKETING}}", () => CONSENT_TEXTS.marketing.text)
    .replace("{{NOTICE}}", () => notice)
    .replace("{{POLICY}}", POLICY_PATH)
  const html = page
    .replace("<!--PORTAL_CONSENT-->", () => block)
    .replace("<!--PORTAL_FORM-->", () => `<script>window.PORTAL_SLUG=${JSON.stringify(slug)}</script>\n<script>${script}</script>`)
  return new NextResponse(html, {
    headers: { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex, nofollow" },
  })
}
