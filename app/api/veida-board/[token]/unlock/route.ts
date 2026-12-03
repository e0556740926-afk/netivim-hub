// Access code for the link-only invitee board. Public in middleware (under /api/veida-board).
import { NextRequest } from 'next/server'
import { boardFailure, unlockBoard } from '@/lib/veida-board-server'

export async function POST(req: NextRequest, ctx: { params: Promise<{ token: string }> }) {
  try {
    const body = await req.json().catch(() => null)
    return await unlockBoard((await ctx.params).token, body?.code)
  } catch (e) { return boardFailure(e) }
}
