import { NextRequest, NextResponse } from "next/server";
import { currentUser } from "@/lib/auth-server";
import { logAudit } from "@/lib/audit";
import { LEAD_MOVERS, MAX_PER_REQUEST, moveAttendeeToLead, type MoveResult } from "@/lib/attendee-leads";

/**
 * POST { ids: number[], coordinator_id?: number | null } — managers only.
 * Moves registrants into leads (and on to Salesforce). The page sends
 * small batches so each request finishes well inside the function timeout.
 */
export async function POST(req: NextRequest) {
  const me = await currentUser(req);
  if (!me) return NextResponse.json({ error: "לא מורשה" }, { status: 401 });
  if (!LEAD_MOVERS.includes(me.role)) return NextResponse.json({ error: "רק מנהלים יכולים להעביר נרשמים ללידים" }, { status: 403 });

  const d = await req.json();
  const ids: number[] = Array.isArray(d.ids) ? d.ids.map(Number).filter(Boolean) : [];
  if (!ids.length) return NextResponse.json({ error: "לא נבחרו נרשמים" }, { status: 400 });
  if (ids.length > MAX_PER_REQUEST) return NextResponse.json({ error: `עד ${MAX_PER_REQUEST} בכל בקשה` }, { status: 400 });
  const coordinatorId = d.coordinator_id ? Number(d.coordinator_id) : null;

  const results: MoveResult[] = [];
  for (const id of ids) results.push(await moveAttendeeToLead(id, coordinatorId, { id: me.id, name: me.name, email: me.email }));

  const moved = results.filter(r => r.ok).length;
  const firstLead = results.find(r => r.ok && r.lead_id)?.lead_id;
  if (moved && firstLead) logAudit({ entityType: "lead", entityId: firstLead, action: "update", actorId: me.id, actorName: me.name, actorEmail: me.email,
    summary: `הועברו ${moved} נרשמים ללידים` });
  return NextResponse.json({ results });
}
