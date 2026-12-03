import { NextResponse } from "next/server"
import { getPrivacyConfig, publicPrivacy } from "@/lib/privacy"

/** Organisation details for the privacy notice on public forms (no personal data). */
export async function GET() {
  return NextResponse.json({ privacy: publicPrivacy(await getPrivacyConfig()) }, { headers: { "Cache-Control": "public, max-age=300" } })
}
