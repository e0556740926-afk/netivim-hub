import { SessionUser } from "@/lib/session";

/**
 * MCP tools for נתיבים שטח.
 *
 * Every tool works by calling the system's own /api routes *as the
 * connected user* (a short-lived session cookie minted per request), so
 * the connector gets exactly the permissions, row-level scoping,
 * validation, notifications and audit log the user already has in the
 * app — nothing is re-implemented and nothing can be widened here.
 */

export interface ToolCtx {
  user: SessionUser;
  call: (method: string, path: string, opts?: { query?: Record<string, any>; body?: any }) => Promise<any>;
}

export class ToolError extends Error {}

type Schema = Record<string, any>;
export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Schema;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  run: (args: any, ctx: ToolCtx) => Promise<any>;
}

// ── Reference labels (same as lib/utils.ts) ───────────────────────────
export const LABELS = {
  task_status: { todo: "לביצוע", inprogress: "בתהליך", waiting: "ממתין לתשובה", done: "בוצע" },
  task_type: { call: "שיחה", meeting: "פגישה", materials: "חומרים", backoffice: "בק-אופיס" },
  task_priority: { urgent: "דחוף", normal: "רגיל", low: "נמוך" },
  task_recurrence: { daily: "יומי", weekly: "שבועי", monthly: "חודשי" },
  contact_status: { active: "שותף פעיל", initial: "נוצר קשר", meeting: "פגישה", cold: "ליד קר", irrelevant: "לא רלוונטי" },
  contact_type: { authority: "רשות/מוסד", partner: "שותף" },
  district: { center: "מרכז", jerusalem: "ירושלים", south: "דרום", north: "צפון" },
  event_status: { planning: "תכנון ראשוני", pending_approval: "ממתין לאישור", approved: "מאושר", marketing: "בפרסום", done: "בוצע", cancelled: "בוטל" },
  interaction_type: { call: "שיחה", meeting: "פגישה" },
};

// ── helpers ───────────────────────────────────────────────────────────
const str = (v: any) => (v == null ? "" : String(v));
const today = () => new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10); // Israel date, close enough for "overdue"
const dateOnly = (v: any) => (v ? str(v).slice(0, 10) : "");

function matches(row: any, q: string | undefined, fields: string[]) {
  if (!q) return true;
  const needle = q.trim().toLowerCase();
  return fields.some(f => {
    const v = row?.[f];
    return (Array.isArray(v) ? v.join(" ") : str(v)).toLowerCase().includes(needle);
  });
}

function page<T>(rows: T[], limit: any, offset: any) {
  const l = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const o = Math.max(Number(offset) || 0, 0);
  return { total: rows.length, offset: o, returned: Math.min(l, Math.max(rows.length - o, 0)), items: rows.slice(o, o + l) };
}

function pick(row: any, keys: string[]) {
  const o: any = {};
  for (const k of keys) if (row?.[k] !== undefined) o[k] = row[k];
  return o;
}

function need(v: any, name: string) {
  if (v === undefined || v === null || v === "") throw new ToolError(`חסר שדה חובה: ${name}`);
  return v;
}

const TASK_FIELDS = ["id", "title", "details", "type", "status", "priority", "due_date", "assignees", "assigned_to_name", "participant_names", "recurrence", "contact_id", "event_id", "coordinator_id", "created_at"];
const CONTACT_FIELDS = ["id", "name", "org", "role", "phone", "email", "type", "status", "potential", "owner", "coordinator_id", "city", "district", "last_contact", "notes", "interaction_count"];
const EVENT_FIELDS = ["id", "name", "date", "time", "location", "status", "approved", "coordinator_id", "coordinator_name", "partner_contact_id", "partner_name", "budget_planned", "target_attendees", "capacity", "attendee_count", "checked_in_count", "waitlist_count", "leads_from_event", "actual_attendees", "summary", "slug"];
const LEAD_FIELDS = ["id", "name", "phone", "email", "city", "age", "interest", "source", "status", "coordinator_id", "owner_display", "event_id", "event_name", "partner_name", "lead_source_label", "arrival_channel_label", "notes", "created_at"];

async function getTask(ctx: ToolCtx, id: number) {
  const r = await ctx.call("GET", "/api/tasks", { query: { full: 1 } });
  const t = (r.tasks || []).find((x: any) => Number(x.id) === Number(id));
  if (!t) throw new ToolError(`משימה ${id} לא נמצאה, או שאין לך הרשאה לראות אותה`);
  return t;
}

async function getEvent(ctx: ToolCtx, id: number) {
  const r = await ctx.call("GET", "/api/events");
  const e = (r.events || []).find((x: any) => Number(x.id) === Number(id));
  if (!e) throw new ToolError(`אירוע ${id} לא נמצא`);
  return e;
}

// ── Allowed paths for the generic api_request tool ────────────────────
const BLOCKED_PREFIXES = ["/api/auth", "/api/session", "/api/oauth", "/api/mcp", "/api/admin/view-as", "/api/whatsapp/webhook", "/api/messaging/webhooks", "/api/newsletter/webhook", "/api/integrations"];
function checkPath(path: string) {
  if (typeof path !== "string" || !path.startsWith("/api/") || path.includes("..") || path.includes("//") || /[?#\s]/.test(path)) {
    throw new ToolError("path חייב להתחיל ב-/api/ ובלי query string (העבירו פרמטרים ב-query)");
  }
  if (BLOCKED_PREFIXES.some(p => path === p || path.startsWith(p + "/"))) throw new ToolError("נתיב זה אינו זמין דרך המחבר");
}

const API_CATALOG = `
נתיבי API עיקריים (ההרשאות נאכפות לפי המשתמש המחובר):
משימות: GET/POST/PATCH/DELETE /api/tasks · /api/tasks/{id}/comments (GET/POST) · /api/tasks/{id}/checklist (GET/POST/PATCH/DELETE) · /api/task-templates, /api/task-templates/apply
אנשי קשר: GET/POST/PATCH/DELETE/PUT(שחזור) /api/contacts · GET /api/contacts/{id} · /api/contacts/organizations · /api/contacts/bulk · /api/contacts/transfer · POST /api/contacts/referral-link
אינטראקציות: POST/PATCH/DELETE /api/interactions
אירועים: GET/POST /api/events · PATCH/DELETE /api/events/{id} · /api/events/{id}/attendees · /api/events/{id}/registration · /api/events/{id}/invites · /api/events/{id}/vendors · /api/events/{id}/bot-info · GET /api/events/insights · POST /api/events/bulk
לידים: GET/POST/PATCH/DELETE/PUT /api/leads · GET /api/leads/check-duplicate · POST /api/leads/bulk · POST /api/leads/salesforce
רכזים ומשתמשים: GET /api/coord · GET /api/coord/activity · GET /api/admin/coordinators/{id} · GET /api/admin/coordinators/compare · GET /api/users · GET /api/users/all · GET /api/users/assignees · GET/POST /api/targets
דשבורדים ודוחות: GET /api/dashboard · /api/dashboard/field · /api/dashboard/coord · /api/reports (GET/POST) · /api/reports/weekly-summary · /api/reports/monthly-summary · /api/audit-log
שגרות ניהול: /api/routines (GET/POST/PATCH/DELETE) · /api/routines/occurrences (GET/PATCH) · /api/meetings
מרכז הודעות: /api/messaging/overview · /api/messaging/audiences · /api/messaging/campaigns (+ /{id}, /{id}/test, /{id}/approve, /{id}/stop, /{id}/report) · /api/messaging/callbacks · /api/messaging/inbound · /api/messaging/connections
ניוזלטר: /api/newsletter/issues (+ /{id}, /{id}/send, /test) · /api/newsletter/subscribers · /api/newsletter/audiences
ידע: /api/knowledge/... · הוצאות: /api/expenses · חיפוש: GET /api/search?q=
בוט וואטסאפ (מנהל): /api/admin/whatsapp-bot (+ /scheduled, /broadcast, /knowledge, /groups)
הגדרות (מנהל): /api/admin/lead-sources · /api/admin/arrival-channels · /api/admin/custom-fields · /api/admin/automation-settings · /api/admin/leaderboard-sources
`.trim();

// ── Tools ─────────────────────────────────────────────────────────────
export const TOOLS: ToolDef[] = [
  {
    name: "whoami",
    title: "מי אני",
    description: "Returns the connected Netivim user (name, role, area) and the reference labels for statuses/types used across the system. Call this first in a new conversation.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    run: async (_a, ctx) => ({ user: pick(ctx.user, ["id", "name", "email", "role", "area"]), today: today(), labels: LABELS }),
  },
  {
    name: "search",
    title: "חיפוש כללי",
    description: "Free-text search across contacts, leads, events and tasks (up to 5 of each). Use to find an id before using other tools.",
    inputSchema: { type: "object", properties: { q: { type: "string", description: "At least 2 characters (Hebrew is fine)" } }, required: ["q"] },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => ctx.call("GET", "/api/search", { query: { q: need(a.q, "q") } }),
  },

  // ── Tasks ──
  {
    name: "list_tasks",
    title: "רשימת משימות",
    description: "List tasks the user may see (coordinators see only their own). Done tasks are excluded unless status='done' or include_done=true. Sorted by due date.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Text in title/details" },
        status: { type: "string", enum: Object.keys(LABELS.task_status) },
        assignee: { type: "string", description: "Assignee name (as shown in the system)" },
        priority: { type: "string", enum: Object.keys(LABELS.task_priority) },
        due_from: { type: "string", description: "YYYY-MM-DD" },
        due_to: { type: "string", description: "YYYY-MM-DD" },
        overdue_only: { type: "boolean" },
        contact_id: { type: "integer" },
        event_id: { type: "integer" },
        include_done: { type: "boolean" },
        limit: { type: "integer", default: 50 },
        offset: { type: "integer", default: 0 },
      },
    },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => {
      const r = await ctx.call("GET", "/api/tasks", { query: { full: 1 } });
      const t0 = today();
      const rows = (r.tasks || []).filter((t: any) => {
        if (a.status ? t.status !== a.status : !a.include_done && !a.overdue_only && t.status === "done") return false;
        if (a.assignee && !(t.assignees || []).some((n: string) => n.includes(a.assignee))) return false;
        if (a.priority && (t.priority || "normal") !== a.priority) return false;
        const due = dateOnly(t.due_date);
        if (a.due_from && (!due || due < a.due_from)) return false;
        if (a.due_to && (!due || due > a.due_to)) return false;
        if (a.overdue_only && !(due && due < t0 && t.status !== "done")) return false;
        if (a.contact_id && Number(t.contact_id) !== Number(a.contact_id)) return false;
        if (a.event_id && Number(t.event_id) !== Number(a.event_id)) return false;
        return matches(t, a.q, ["title", "details"]);
      }).map((t: any) => ({ ...pick(t, TASK_FIELDS), due_date: dateOnly(t.due_date) }));
      return page(rows, a.limit, a.offset);
    },
  },
  {
    name: "get_task",
    title: "פרטי משימה",
    description: "Full task details including its comment thread and checklist.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => {
      const t = await getTask(ctx, need(a.id, "id"));
      const [comments, checklist] = await Promise.all([
        ctx.call("GET", `/api/tasks/${Number(a.id)}/comments`).catch(() => ({ comments: [] })),
        ctx.call("GET", `/api/tasks/${Number(a.id)}/checklist`).catch(() => ({})),
      ]);
      return { task: { ...pick(t, TASK_FIELDS), due_date: dateOnly(t.due_date) }, comments: comments.comments || [], checklist: checklist.items || checklist.checklist || [] };
    },
  },
  {
    name: "create_task",
    title: "יצירת משימה",
    description: "Create a task. Assignees are user names exactly as in list_people. Assignees are notified (push/email/WhatsApp) unless notify=false.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        details: { type: "string" },
        type: { type: "string", enum: Object.keys(LABELS.task_type), default: "call" },
        assignees: { type: "array", items: { type: "string" }, description: "Names; defaults to the current user" },
        due_date: { type: "string", description: "YYYY-MM-DD" },
        priority: { type: "string", enum: Object.keys(LABELS.task_priority), default: "normal" },
        status: { type: "string", enum: Object.keys(LABELS.task_status), default: "todo" },
        recurrence: { type: "string", enum: Object.keys(LABELS.task_recurrence), description: "Optional repeat rule" },
        contact_id: { type: "integer" },
        event_id: { type: "integer" },
        notify: { type: "boolean", default: true },
      },
      required: ["title"],
    },
    run: async (a, ctx) => {
      const body = {
        title: need(a.title, "title"), details: a.details || "", type: a.type || "call",
        assignees: Array.isArray(a.assignees) && a.assignees.length ? a.assignees : [ctx.user.name],
        due_date: a.due_date || null, priority: a.priority || "normal", status: a.status || "todo",
        recurrence: a.recurrence || null, contact_id: a.contact_id || null, event_id: a.event_id || null,
        notify: a.notify !== false, assigned_by: ctx.user.name,
      };
      const r = await ctx.call("POST", "/api/tasks", { body });
      return { created: pick(r.task, TASK_FIELDS) };
    },
  },
  {
    name: "update_task",
    title: "עדכון משימה",
    description: "Update any fields of a task (only the fields you pass change). Use for status changes, postponing, reassigning, editing. Newly added assignees are notified unless notify=false.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        title: { type: "string" }, details: { type: "string" },
        type: { type: "string", enum: Object.keys(LABELS.task_type) },
        status: { type: "string", enum: Object.keys(LABELS.task_status) },
        assignees: { type: "array", items: { type: "string" } },
        due_date: { type: "string", description: "YYYY-MM-DD, or empty string to clear" },
        priority: { type: "string", enum: Object.keys(LABELS.task_priority) },
        recurrence: { type: ["string", "null"], enum: [...Object.keys(LABELS.task_recurrence), null] },
        contact_id: { type: ["integer", "null"] }, event_id: { type: ["integer", "null"] },
        notify: { type: "boolean", default: true },
      },
      required: ["id"],
    },
    run: async (a, ctx) => {
      const id = Number(need(a.id, "id"));
      const keys = Object.keys(a).filter(k => !["id", "notify"].includes(k));
      if (!keys.length) throw new ToolError("לא נשלח אף שדה לעדכון");
      // Status-only / due-date-only use the app's narrow update paths.
      if (keys.length === 1 && keys[0] === "status") {
        await ctx.call("PATCH", "/api/tasks", { body: { id, status: a.status, status_only: true } });
        return { ok: true, id, status: a.status };
      }
      if (keys.length === 1 && keys[0] === "due_date") {
        await ctx.call("PATCH", "/api/tasks", { body: { id, due_date: a.due_date || null, due_date_only: true } });
        return { ok: true, id, due_date: a.due_date || null };
      }
      // Full update: the route rewrites every column, so merge with the current row first.
      const t = await getTask(ctx, id);
      const merged: any = {
        id, title: t.title, details: t.details || "", type: t.type, status: t.status,
        assignees: t.assignees || [], due_date: dateOnly(t.due_date) || null, priority: t.priority || "normal",
        recurrence: t.recurrence || null, contact_id: t.contact_id || null, event_id: t.event_id || null,
      };
      for (const k of keys) merged[k] = a[k] === "" ? null : a[k];
      merged.notify = a.notify !== false;
      merged.assigned_by = ctx.user.name;
      const r = await ctx.call("PATCH", "/api/tasks", { body: merged });
      return { ok: true, id, notified: r.notified || 0 };
    },
  },
  {
    name: "add_task_comment",
    title: "תגובה על משימה",
    description: "Add a comment to a task's thread (signed with the current user's name).",
    inputSchema: { type: "object", properties: { task_id: { type: "integer" }, body: { type: "string" } }, required: ["task_id", "body"] },
    run: async (a, ctx) => ctx.call("POST", `/api/tasks/${Number(need(a.task_id, "task_id"))}/comments`, { body: { body: need(a.body, "body") } }),
  },

  // ── Contacts ──
  {
    name: "list_contacts",
    title: "רשימת אנשי קשר ושותפים",
    description: "List contacts/partners (אנשי קשר ושותפים) with interaction counts. Filter by text, status, type, district, city or coordinator.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Text in name/org/role/phone/email/notes/city" },
        status: { type: "string", enum: Object.keys(LABELS.contact_status) },
        type: { type: "string", enum: Object.keys(LABELS.contact_type) },
        district: { type: "string", enum: Object.keys(LABELS.district) },
        city: { type: "string" },
        coordinator_id: { type: "integer" },
        limit: { type: "integer", default: 50 }, offset: { type: "integer", default: 0 },
      },
    },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => {
      const r = await ctx.call("GET", "/api/contacts", { query: a.coordinator_id ? { coordinator_id: a.coordinator_id } : {} });
      const rows = (r.contacts || []).filter((c: any) =>
        (!a.status || c.status === a.status) && (!a.type || c.type === a.type) &&
        (!a.district || c.district === a.district) && (!a.city || str(c.city).includes(a.city)) &&
        matches(c, a.q, ["name", "org", "role", "phone", "email", "notes", "city", "owner"]),
      ).map((c: any) => ({ ...pick(c, CONTACT_FIELDS), last_contact: dateOnly(c.last_contact) }));
      return page(rows, a.limit, a.offset);
    },
  },
  {
    name: "get_contact",
    title: "כרטיס איש קשר",
    description: "Full contact card: details, interaction history, open tasks and related leads.",
    inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => {
      const r = await ctx.call("GET", `/api/contacts/${Number(need(a.id, "id"))}`);
      if (!r.contact) throw new ToolError(`איש קשר ${a.id} לא נמצא`);
      return r;
    },
  },
  {
    name: "create_contact",
    title: "יצירת איש קשר",
    description: "Create a contact/partner. Required: name, phone, role. Fails with a duplicate notice if the phone exists (pass force=true to save anyway). Coordinators always create under their own record.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" }, phone: { type: "string" }, role: { type: "string", description: "Job title, e.g. ראש ישיבה" },
        org: { type: "string" }, email: { type: "string" },
        type: { type: "string", enum: Object.keys(LABELS.contact_type), default: "partner" },
        status: { type: "string", enum: Object.keys(LABELS.contact_status), default: "cold" },
        potential: { type: "integer", minimum: 1, maximum: 5 },
        city: { type: "string" }, district: { type: "string", enum: Object.keys(LABELS.district) },
        coordinator_id: { type: "integer" }, notes: { type: "string" }, force: { type: "boolean" },
        partner_organization_id: { type: "integer", description: "Organization from the registry (contacts/organizations)" },
      },
      required: ["name", "phone", "role"],
    },
    run: async (a, ctx) => {
      const r = await ctx.call("POST", "/api/contacts", { body: { ...a } });
      return { created: pick(r.contact, CONTACT_FIELDS) };
    },
  },
  {
    name: "update_contact",
    title: "עדכון איש קשר",
    description: "Update a contact (only the fields you pass change), e.g. status, notes, owner coordinator, city/district.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        name: { type: "string" }, phone: { type: "string" }, role: { type: "string" }, org: { type: "string" }, email: { type: "string" },
        type: { type: "string", enum: Object.keys(LABELS.contact_type) },
        status: { type: "string", enum: Object.keys(LABELS.contact_status) },
        potential: { type: "integer", minimum: 1, maximum: 5 },
        city: { type: "string" }, district: { type: "string", enum: Object.keys(LABELS.district) },
        coordinator_id: { type: ["integer", "null"] }, notes: { type: "string" }, last_contact: { type: "string" },
        partner_organization_id: { type: ["integer", "null"], description: "Organization from the registry (contacts/organizations)" },
      },
      required: ["id"],
    },
    run: async (a, ctx) => {
      const id = Number(need(a.id, "id"));
      const cur = await ctx.call("GET", `/api/contacts/${id}`);
      const c = cur.contact;
      if (!c) throw new ToolError(`איש קשר ${id} לא נמצא`);
      // The route rewrites the main columns on every PATCH — send the merged record.
      const body: any = {
        id, name: c.name, org: c.org || "", role: c.role || "", phone: c.phone || "", email: c.email || "",
        type: c.type, status: c.status, potential: c.potential || 1, last_contact: dateOnly(c.last_contact) || null,
        notes: c.notes || "", owner: c.owner || "",
      };
      if (c.partner_organization_id) body.partner_organization_id = c.partner_organization_id;
      for (const k of Object.keys(a)) if (k !== "id") body[k] = a[k];
      // A new org name (without an id) should be looked up by name, not overridden by the old id.
      if ("org" in a && !("partner_organization_id" in a)) delete body.partner_organization_id;
      await ctx.call("PATCH", "/api/contacts", { body });
      return { ok: true, id };
    },
  },
  {
    name: "log_interaction",
    title: "תיעוד שיחה/פגישה",
    description: "Log a call or meeting with a contact (updates the contact's last-contact date).",
    inputSchema: {
      type: "object",
      properties: {
        contact_id: { type: "integer" }, date: { type: "string", description: "YYYY-MM-DD, default today" },
        type: { type: "string", enum: Object.keys(LABELS.interaction_type), default: "call" },
        summary: { type: "string" }, next_step: { type: "string" },
      },
      required: ["contact_id", "summary"],
    },
    run: async (a, ctx) => {
      const c = await ctx.call("GET", `/api/contacts/${Number(need(a.contact_id, "contact_id"))}`);
      if (!c.contact) throw new ToolError(`איש קשר ${a.contact_id} לא נמצא`);
      return ctx.call("POST", "/api/interactions", {
        body: { contact_id: Number(a.contact_id), coordinator_id: c.contact.coordinator_id || null, date: a.date || today(), type: a.type || "call", summary: a.summary || "", next_step: a.next_step || "" },
      });
    },
  },

  // ── Events ──
  {
    name: "list_events",
    title: "רשימת אירועים",
    description: "List events with registration/attendance counts and leads collected.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string" }, status: { type: "string", enum: Object.keys(LABELS.event_status) },
        from: { type: "string", description: "YYYY-MM-DD" }, to: { type: "string", description: "YYYY-MM-DD" },
        upcoming_only: { type: "boolean" }, coordinator_id: { type: "integer" },
        limit: { type: "integer", default: 50 }, offset: { type: "integer", default: 0 },
      },
    },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => {
      const r = await ctx.call("GET", "/api/events");
      const t0 = today();
      const spend = new Map<number, number>();
      for (const x of r.expenses || []) spend.set(Number(x.event_id), (spend.get(Number(x.event_id)) || 0) + Number(x.amount || 0));
      const rows = (r.events || []).filter((e: any) => {
        const d = dateOnly(e.date);
        if (a.status && e.status !== a.status) return false;
        if (a.from && (!d || d < a.from)) return false;
        if (a.to && (!d || d > a.to)) return false;
        if (a.upcoming_only && (!d || d < t0)) return false;
        if (a.coordinator_id && Number(e.coordinator_id) !== Number(a.coordinator_id)) return false;
        return matches(e, a.q, ["name", "location", "coordinator_name", "partner_name"]);
      }).map((e: any) => ({ ...pick(e, EVENT_FIELDS), date: dateOnly(e.date), spent: spend.get(Number(e.id)) || 0 }));
      return page(rows, a.limit, a.offset);
    },
  },
  {
    name: "get_event_attendees",
    title: "נרשמים לאירוע",
    description: "Registrants/attendees of an event (including waitlist and check-in state).",
    inputSchema: { type: "object", properties: { event_id: { type: "integer" } }, required: ["event_id"] },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => ctx.call("GET", `/api/events/${Number(need(a.event_id, "event_id"))}/attendees`),
  },
  {
    name: "create_event",
    title: "יצירת אירוע",
    description: "Create an event. It starts as 'pending_approval'; use update_event with approve=true to approve it.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" }, date: { type: "string", description: "YYYY-MM-DD" }, time: { type: "string", description: "HH:MM" },
        location: { type: "string" }, budget_planned: { type: "number" }, target_attendees: { type: "integer" }, capacity: { type: "integer" },
        partner_contact_id: { type: "integer" }, coordinator_id: { type: "integer" },
      },
      required: ["name"],
    },
    run: async (a, ctx) => {
      const r = await ctx.call("POST", "/api/events", { body: { ...a } });
      return { created: pick(r.event, EVENT_FIELDS) };
    },
  },
  {
    name: "update_event",
    title: "עדכון אירוע",
    description: "Update an event (only the fields you pass change). approve=true approves it (notifies the coordinator and creates the standard checklist tasks). Pass actual_attendees/leads_collected/summary to record results.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" },
        approve: { type: "boolean" },
        name: { type: "string" }, date: { type: "string" }, time: { type: "string" }, location: { type: "string" },
        status: { type: "string", enum: Object.keys(LABELS.event_status) },
        budget_planned: { type: "number" }, target_attendees: { type: "integer" }, capacity: { type: ["integer", "null"] },
        partner_contact_id: { type: ["integer", "null"] },
        actual_attendees: { type: "integer" }, leads_collected: { type: "integer" }, summary: { type: "string" },
      },
      required: ["id"],
    },
    run: async (a, ctx) => {
      const id = Number(need(a.id, "id"));
      if (a.approve) {
        await ctx.call("PATCH", `/api/events/${id}`, { body: { approve: true } });
        return { ok: true, id, approved: true };
      }
      const e = await getEvent(ctx, id);
      const results = ["actual_attendees", "leads_collected", "summary"].filter(k => k in a);
      const edits = Object.keys(a).filter(k => !["id", "approve", ...results].includes(k));
      if (results.length) {
        await ctx.call("PATCH", `/api/events/${id}`, { body: {
          results: true,
          actual_attendees: a.actual_attendees ?? e.actual_attendees ?? 0,
          leads_collected: a.leads_collected ?? e.leads_collected ?? 0,
          summary: a.summary ?? e.summary ?? "",
        } });
      }
      if (edits.length) {
        const body: any = {
          name: e.name, date: dateOnly(e.date) || null, time: e.time || "", location: e.location || "", status: e.status,
          budget_planned: e.budget_planned || 0, target_attendees: e.target_attendees || 0, capacity: e.capacity ?? null,
          partner_contact_id: e.partner_contact_id || null, approved: !!e.approved,
        };
        for (const k of edits) body[k] = a[k];
        await ctx.call("PATCH", `/api/events/${id}`, { body });
      }
      if (!results.length && !edits.length) throw new ToolError("לא נשלח אף שדה לעדכון");
      return { ok: true, id };
    },
  },

  // ── Leads ──
  {
    name: "list_leads",
    title: "רשימת לידים",
    description: "List leads (coordinators see their own; viewers get counts by status only). Newest first.",
    inputSchema: {
      type: "object",
      properties: {
        q: { type: "string", description: "Text in name/phone/city/notes" }, status: { type: "string" },
        coordinator_id: { type: "integer" }, event_id: { type: "integer" }, source: { type: "string" },
        created_from: { type: "string", description: "YYYY-MM-DD" }, created_to: { type: "string", description: "YYYY-MM-DD" },
        limit: { type: "integer", default: 50 }, offset: { type: "integer", default: 0 },
      },
    },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => {
      const r = await ctx.call("GET", "/api/leads", { query: a.coordinator_id ? { coordinator_id: a.coordinator_id } : {} });
      if (r.status_only) return { status_counts_only: true, aggregate: r.aggregate };
      const rows = (r.leads || []).filter((l: any) => {
        const c = dateOnly(l.created_at);
        return (!a.status || l.status === a.status) && (!a.event_id || Number(l.event_id) === Number(a.event_id)) &&
          (!a.source || l.source === a.source) && (!a.created_from || c >= a.created_from) && (!a.created_to || c <= a.created_to) &&
          matches(l, a.q, ["name", "phone", "city", "notes", "owner_display"]);
      }).map((l: any) => pick(l, LEAD_FIELDS));
      return page(rows, a.limit, a.offset);
    },
  },
  {
    name: "create_lead",
    title: "הזנת ליד",
    description: "Enter a new lead (it is also sent on to Salesforce automatically). Coordinators' leads are attributed to them.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" }, phone: { type: "string" }, city: { type: "string" }, age: { type: "integer" },
        email: { type: "string" }, id_number: { type: "string", description: "Israeli ID (optional, validated)" },
        interest: { type: "string" }, notes: { type: "string" }, is_parent: { type: "boolean" },
        coordinator_id: { type: "integer" }, event_id: { type: "integer" }, contact_id: { type: "integer", description: "Referring partner" },
        lead_source_id: { type: "integer" }, arrival_channel_id: { type: "integer" },
      },
      required: ["name", "phone"],
    },
    run: async (a, ctx) => {
      const r = await ctx.call("POST", "/api/leads", { body: { source: "manual", ...a } });
      return { created: pick(r.lead, LEAD_FIELDS) };
    },
  },
  {
    name: "update_lead",
    title: "עדכון ליד",
    description: "Update a lead. Coordinators may only change the status of their own leads; managers may edit any field passed.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "integer" }, status: { type: "string" }, name: { type: "string" }, phone: { type: "string" }, city: { type: "string" },
        age: { type: "integer" }, email: { type: "string" }, notes: { type: "string" }, interest: { type: "string" },
        coordinator_id: { type: ["integer", "null"] }, event_id: { type: ["integer", "null"] },
      },
      required: ["id"],
    },
    run: async (a, ctx) => ctx.call("PATCH", "/api/leads", { body: { ...a } }),
  },

  // ── People & dashboards ──
  {
    name: "list_people",
    title: "רכזים ומנהלים",
    description: "Coordinators and managers who can be assigned tasks/leads (names to use in assignees, coordinator ids).",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    run: async (_a, ctx) => ctx.call("GET", "/api/users/assignees"),
  },
  {
    name: "get_dashboard",
    title: "דשבורד",
    description: "Dashboard numbers. kind: 'main' (management overview, trends, leads by coordinator), 'field' (field activity — managers only), 'coord' (the current coordinator's own dashboard).",
    inputSchema: { type: "object", properties: { kind: { type: "string", enum: ["main", "field", "coord"], default: "main" } } },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => ctx.call("GET", a.kind === "field" ? "/api/dashboard/field" : a.kind === "coord" ? "/api/dashboard/coord" : "/api/dashboard"),
  },
  {
    name: "get_report_summary",
    title: "סיכום שבועי/חודשי",
    description: "The weekly or monthly summary report, as shown on the printable reports page.",
    inputSchema: { type: "object", properties: { period: { type: "string", enum: ["weekly", "monthly"] }, params: { type: "object", description: "Optional query params, e.g. {\"month\":\"2026-11\"}", additionalProperties: true } }, required: ["period"] },
    annotations: { readOnlyHint: true },
    run: async (a, ctx) => ctx.call("GET", a.period === "monthly" ? "/api/reports/monthly-summary" : "/api/reports/weekly-summary", { query: a.params || {} }),
  },

  // ── Full access escape hatch ──
  {
    name: "api_catalog",
    title: "מפת ה-API",
    description: "Lists the system's API endpoints, for anything the dedicated tools don't cover (campaigns, newsletter, routines, budgets, settings, bot...). Use with api_request.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
    run: async () => ({ catalog: API_CATALOG, tip: "Read a GET endpoint first to learn the payload shape before writing to it." }),
  },
  {
    name: "api_request",
    title: "קריאה ישירה ל-API",
    description: "Call any Netivim /api endpoint as the connected user (same permissions as in the app). For writes and especially DELETE or anything that sends messages to people, confirm with the user first. Body is JSON.",
    inputSchema: {
      type: "object",
      properties: {
        method: { type: "string", enum: ["GET", "POST", "PATCH", "PUT", "DELETE"] },
        path: { type: "string", description: "e.g. /api/routines or /api/events/12/attendees" },
        query: { type: "object", additionalProperties: true },
        body: { description: "JSON body for POST/PATCH/PUT/DELETE" },
      },
      required: ["method", "path"],
    },
    annotations: { destructiveHint: true, openWorldHint: true },
    run: async (a, ctx) => {
      checkPath(a.path);
      const m = String(a.method || "GET").toUpperCase();
      if (!["GET", "POST", "PATCH", "PUT", "DELETE"].includes(m)) throw new ToolError("method לא נתמך");
      return ctx.call(m, a.path, { query: a.query || {}, body: m === "GET" ? undefined : a.body });
    },
  },
];

export const TOOL_MAP = new Map(TOOLS.map(t => [t.name, t]));
