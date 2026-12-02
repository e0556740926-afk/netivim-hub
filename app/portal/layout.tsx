import type { Metadata } from "next"

// Public portal: reachable by anyone with the link, but kept out of search engines.
export const metadata: Metadata = {
  title: "פורטל נתיבים",
  robots: { index: false, follow: false, nocache: true },
}

export default function PortalLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>
}
