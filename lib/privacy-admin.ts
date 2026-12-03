// Shared guard for /api/admin/privacy/* — chief admins only (middleware blocks
// /api/admin for everyone else too; this is the second lock).
import { NextRequest, NextResponse } from "next/server"
import { currentUser } from "@/lib/auth-server"
import { logAudit } from "@/lib/audit"

export async function adminOnly(req: NextRequest) {
  const me = await currentUser(req)
  if (!me) return NextResponse.json({ error: "לא מורשה" }, { status: 401 })
  if (me.role !== "admin") return NextResponse.json({ error: "אין הרשאה" }, { status: 403 })
  return me
}
export const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })
export async function privacyAudit(me: { id?: number; name?: string; email?: string }, summary: string, action: "view" | "update" | "delete" = "update") {
  await logAudit({ entityType: "setting", entityId: 0, action, actorId: me.id, actorName: me.name, actorEmail: me.email, summary: `פרטיות: ${summary}` })
}
