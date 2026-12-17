import sql from "@/lib/db";
import { createLead, type Actor } from "@/lib/leads-create";
import type { SyncState } from "@/lib/salesforce-push";

/** Roles allowed to move event registrants into leads ("managers"). */
export const LEAD_MOVERS = ["admin", "ceo", "field_manager", "recruitment_manager"];

/** Max registrants per request — each one waits on the Make → Salesforce call (up to 8s), so the page sends small batches. */
export const MAX_PER_REQUEST = 3;

export type MoveResult = { id: number; ok: boolean; lead_id?: number; sf_state?: SyncState | null; skipped?: string; error?: string };

/** Finds a form answer by its field label (e.g. "גיל", "עיר"), since each event's form names its own field ids. */
function answerByLabel(a: any, labels: RegExp): string {
  const answers = a.registration_answers || {};
  for (const f of (a.registration_fields || []) as any[]) {
    if (f?.id && labels.test(String(f.label || "")) && answers[f.id] != null && answers[f.id] !== "") return String(answers[f.id]);
  }
  for (const k of Object.keys(answers)) if (labels.test(k)) return String(answers[k] ?? "");
  return "";
}

let eventChannelId: number | null | undefined;
async function eventArrivalChannel(): Promise<number | null> {
  if (eventChannelId !== undefined) return eventChannelId;
  try {
    const [r] = await sql`SELECT id FROM arrival_channels WHERE label LIKE 'אירוע%' ORDER BY id LIMIT 1`;
    eventChannelId = r ? Number(r.id) : null;
  } catch { eventChannelId = null; }
  return eventChannelId;
}

/**
 * Moves one registrant into leads through the regular lead pipeline
 * (createLead → Make → Salesforce, status synced back daily). No
 * coordinator unless one is chosen; the lead still counts toward the
 * month's overall target. A registrant already moved is skipped so the
 * same row is never sent twice.
 */
export async function moveAttendeeToLead(attendeeId: number, coordinatorId: number | null, me: Actor): Promise<MoveResult> {
  const [a] = await sql`
    SELECT a.*, e.name AS event_name, u.name AS inviter_name
    FROM event_attendees a JOIN events e ON e.id = a.event_id LEFT JOIN users u ON u.id = a.inviter_id
    WHERE a.id = ${attendeeId} LIMIT 1`;
  if (!a) return { id: attendeeId, ok: false, error: "הנרשם לא נמצא" };
  if ((a as any).anonymized_at) return { id: attendeeId, ok: false, skipped: "הפרטים נמחקו (פרטיות)" };
  if ((a as any).lead_id) return { id: attendeeId, ok: false, skipped: "כבר הועבר ללידים" };
  if (!String(a.phone || "").replace(/\D/g, "")) return { id: attendeeId, ok: false, skipped: "אין מספר טלפון" };

  const ageRaw = answerByLabel(a, /גיל|age/i).replace(/[^\d]/g, "");
  const notes = [`נרשם לאירוע: ${a.event_name}`, a.inviter_name ? `הוזמן ע״י ${a.inviter_name}` : ""].filter(Boolean).join(" · ");
  try {
    const r = await createLead({
      name: a.name,
      phone: a.phone,
      email: a.email || "",
      age: ageRaw ? Number(ageRaw) : null,
      city: answerByLabel(a, /עיר|ישוב|יישוב|city/i),
      source: "manual",
      coordinator_id: coordinatorId || null,
      owner_name: "",
      event_id: a.event_id,
      notes,
      arrival_channel_id: await eventArrivalChannel(),
    }, me);
    if (!r.lead) return { id: attendeeId, ok: false, error: "הליד לא נוצר" };
    await sql`UPDATE event_attendees SET lead_id = ${r.lead.id}, lead_converted_at = now() WHERE id = ${attendeeId}`;
    return { id: attendeeId, ok: true, lead_id: Number(r.lead.id), sf_state: r.lead.sf_sync_state || null };
  } catch (e: any) {
    console.error("[attendee→lead]", attendeeId, e);
    return { id: attendeeId, ok: false, error: String(e?.message || e).slice(0, 200) };
  }
}
