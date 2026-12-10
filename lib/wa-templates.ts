// Approved WhatsApp templates for staff notifications (official number).
// Dependency-free (relative import only) so the Netlify functions can use it.
//
// Inside the 24h window the app keeps sending its regular rich text (and
// buttons); outside it, the matching template below goes out instead, with
// the same content as variables. syncTemplates() submits any template that
// doesn't exist yet in the WhatsApp account (runs from wa-health / the
// webhook handshake), so adding one here is all it takes.
import { cloudCall, wabaId } from "./wa-cloud";

export type TplButton = { type: "QUICK_REPLY"; text: string } | { type: "URL"; text: string; url: string };
export type TplDef = { name: string; body: string; example: string[]; buttons?: TplButton[]; category?: "UTILITY" | "MARKETING" };
/** What a caller passes to send a template: its name, the body values and (optionally) quick-reply payloads. */
export type TplSend = { name: string; params: string[]; quickReplies?: string[] };

const OPEN: TplButton = { type: "URL", text: "פתיחה במערכת", url: "https://netivimportal.org/" };

export const STAFF_TEMPLATES: TplDef[] = [
  { name: "task_assigned", body: "✅ *משימה חדשה*\n\nשלום {{1}},\nהוקצתה לך משימה חדשה על ידי {{2}}:\n*{{3}}*\nיעד: {{4}}\n\nאפשר לראות את כל הפרטים במערכת.",
    example: ["חיים", "אלעזר מיארה", "לתאם פגישה עם רב הקהילה", "15 דצמבר"], buttons: [OPEN] },
  { name: "new_lead", body: "⭐ *ליד חדש*\n\n{{1}}, ליד חדש הגיע דרך הלינק שלך:\n*{{2}}*\n📞 {{3}}\n\nמומלץ ליצור קשר תוך 24 שעות.",
    example: ["שלמה", "יוסף כהן", "050-1234567"], buttons: [OPEN] },
  { name: "event_approved", body: "🎉 *האירוע שלך אושר*\n\nשלום {{1}},\nהאירוע שהצעת אושר על ידי ההנהלה:\n*{{2}}*\n📅 {{3}}\n\nבהצלחה!",
    example: ["חיים", "ערב הורים בבני ברק", "20 דצמבר"], buttons: [OPEN] },
  { name: "task_reminder", body: "⏰ *תזכורת למשימה*\n\n*{{1}}*\n📅 {{2}}\n\nאפשר לסמן ביצוע או לדחות בכפתורים למטה.",
    example: ["לשלוח דיווח לרכז האזור", "היום"], buttons: [{ type: "QUICK_REPLY", text: "בוצע" }, { type: "QUICK_REPLY", text: "מחר" }, { type: "QUICK_REPLY", text: "תאריך אחר" }] },
  { name: "tasks_digest", body: "⏰ *{{1}} משימות לטיפול היום*\n\n{{2}}\n\nאפשר לענות *בוצע* או *דחה* עם מספר המשימה.",
    example: ["3", "1. לתאם פגישה — היום · 2. לשלוח דיווח — באיחור מאתמול · 3. להתקשר לליד — היום"],
    buttons: [{ type: "QUICK_REPLY", text: "המשימות שלי" }, { type: "QUICK_REPLY", text: "דחה הכל למחר" }] },
  { name: "tasks_overdue", body: "⏰ *משימות באיחור ({{1}})*\n\n{{2}}\n\nכדאי לעדכן את הסטטוס במערכת.",
    example: ["2", "• לתאם פגישה · • לשלוח דיווח"], buttons: [OPEN] },
  { name: "tasks_due_today", body: "⚠️ *מועד היום*\n\n{{1}}\n\nעוד רגע והמשימות באיחור.",
    example: ["• לתאם פגישה · • לשלוח דיווח"], buttons: [OPEN] },
  { name: "weekly_report_reminder", body: "📝 *תזכורת*\n\nשלום {{1}}, טרם הגשת דיווח שבועי.\nאפשר להגיש אותו במערכת.",
    example: ["חיים"], buttons: [OPEN] },
  { name: "event_debrief_pending", body: "📋 *תחקיר אירוע ממתין*\n\nהאירוע {{1}} הסתיים — יש לעדכן תוצאות במערכת.",
    example: ["ערב הורים בבני ברק"], buttons: [OPEN] },
  { name: "event_in_3_days", body: "🗓️ *עוד 3 ימים לאירוע*\n\n{{1}}\nהכל מוכן? אפשר לבדוק את הפרטים במערכת.",
    example: ["ערב הורים בבני ברק — אולם הקהילה"], buttons: [OPEN] },
  { name: "routine_reminder", body: "🔁 *תזכורת לשגרה: {{1}}*\n\nשלום {{2}},\nלגבי השגרה: {{3}}\n\nאפשר לעדכן במערכת.",
    example: ["ישיבת צוות", "חיים", "היום (שלישי) בשעה 10:00: ישיבת צוות."], buttons: [OPEN] },
  { name: "routines_today", body: "🔁 *שגרות להיום*\n\n{{1}}\n\nאפשר לעדכן במערכת.",
    example: ["ישיבת צוות (10:00), דיווח שבועי"], buttons: [OPEN] },
  { name: "routines_missed", body: "📝 *שגרות שלא תועדו אתמול*\n\n{{1}}\n\nאפשר להשלים את התיעוד במערכת.",
    example: ["ישיבת צוות, סיור שטח"], buttons: [OPEN] },
  { name: "daily_summary", body: "📊 *סיכום יומי*\n\n{{1}}\n\nהפירוט המלא בדשבורד.",
    example: ["📝 דיווח חסר: חיים · ⏰ באיחור: שלמה (2)"], buttons: [OPEN] },
  { name: "recurring_task", body: "🔁 *משימה חוזרת ({{1}})*\n\n*{{2}}*\n\nהמשימה נוספה לרשימה שלך במערכת.",
    example: ["שבועית", "לעדכן את טבלת הלידים"], buttons: [OPEN] },
];

export const tpl = (name: string, params: (string | number | null | undefined)[], quickReplies?: string[]): TplSend =>
  ({ name, params: params.map(p => String(p ?? "").trim() || "—"), ...(quickReplies ? { quickReplies } : {}) });

function toComponents(d: TplDef) {
  const components: any[] = [{ type: "BODY", text: d.body, example: { body_text: [d.example] } }];
  if (d.buttons?.length) components.push({ type: "BUTTONS", buttons: d.buttons });
  return components;
}

/** Submits every STAFF_TEMPLATES entry that the account doesn't have yet. Never throws. */
export async function syncTemplates(): Promise<{ ok: boolean; created: string[]; failed: { name: string; error: string }[]; existing: number }> {
  const out = { ok: false, created: [] as string[], failed: [] as { name: string; error: string }[], existing: 0 };
  const waba = wabaId();
  if (!waba) return out;
  const list = await cloudCall(`${waba}/message_templates?fields=name,status&limit=250`, undefined, 10000);
  if (!list.ok) { out.failed.push({ name: "*list*", error: list.error || "list failed" }); return out; }
  const have = new Set<string>((list.data?.data || []).map((t: any) => String(t.name)));
  out.existing = have.size;
  for (const d of STAFF_TEMPLATES) {
    if (have.has(d.name)) continue;
    const r = await cloudCall(`${waba}/message_templates`, { name: d.name, language: "he", category: d.category || "UTILITY", components: toComponents(d) }, 10000);
    if (r.ok) out.created.push(d.name); else out.failed.push({ name: d.name, error: String(r.error || r.status) });
  }
  out.ok = out.failed.length === 0;
  return out;
}
