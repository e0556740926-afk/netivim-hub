import type { Metadata } from 'next'
import VeidaInviteBoard from '@/components/events/VeidaInviteBoard'

// Link-only: no login, never indexed. The token in the URL is the key (checked by the API).
export const metadata: Metadata = {
  title: 'ועידת נתיבים · ניהול מוזמנים',
  robots: { index: false, follow: false, nocache: true },
  referrer: 'no-referrer',
}

export default async function VeidaBoardPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  return <VeidaInviteBoard token={token} />
}
