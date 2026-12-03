// Retention policy for event registrants (from the privacy plan). Used by the
// weekly netlify function and by the admin page's dry run. Relative imports
// only — the scheduled function is bundled on its own.
// Anonymising keeps the row (so event counts stay right) and clears who it was.
type Db = { (strings: TemplateStringsArray, ...values: any[]): Promise<any[]>; query: (q: string, params?: any[]) => Promise<any[]> }

export const RETENTION_RULES = [
  { key: "companions", label: "פרטי מלווים — 30 יום אחרי האירוע" },
  { key: "registrants", label: "נרשמים שלא הסכימו לדיוור ולא עברו ללידים — 12 חודשים אחרי האירוע" },
  { key: "answers", label: "תשובות חופשיות בטופס — 12 חודשים אחרי האירוע" },
  { key: "message_log", label: "יומן הודעות לנרשמים — 7 שנים" },
] as const

const COMPANIONS = `FROM event_attendees a JOIN events e ON e.id = a.event_id
  WHERE a.companion_of IS NOT NULL AND a.anonymized_at IS NULL AND e.date IS NOT NULL AND e.date < CURRENT_DATE - 30`
const REGISTRANTS = `FROM event_attendees a JOIN events e ON e.id = a.event_id
  WHERE a.companion_of IS NULL AND a.anonymized_at IS NULL AND NOT COALESCE(a.marketing_opt_in, false)
    AND e.date IS NOT NULL AND e.date < CURRENT_DATE - interval '12 months'
    AND NOT EXISTS (SELECT 1 FROM leads l WHERE l.deleted_at IS NULL AND right(regexp_replace(COALESCE(l.phone,''),'\\D','','g'),9) = right(regexp_replace(COALESCE(a.phone,''),'\\D','','g'),9) AND COALESCE(a.phone,'') <> '')`
const ANSWERS = `FROM event_attendees a JOIN events e ON e.id = a.event_id
  WHERE a.anonymized_at IS NULL AND a.registration_answers IS NOT NULL AND a.registration_answers <> '{}'::jsonb
    AND e.date IS NOT NULL AND e.date < CURRENT_DATE - interval '12 months'`
const MESSAGE_LOG = `FROM event_messages WHERE sent_at < now() - interval '7 years'`

/** How many rows each rule would touch right now. */
export async function retentionDryRun(db: Db) {
  const n = async (from: string) => Number((await db.query(`SELECT count(*)::int AS n ${from}`))[0]?.n || 0)
  return { companions: await n(COMPANIONS), registrants: await n(REGISTRANTS), answers: await n(ANSWERS), message_log: await n(MESSAGE_LOG) }
}

/** Applies every rule. Returns how many rows each one changed. */
export async function applyRetention(db: Db) {
  const anonymize = `SET name = 'נמחק (תקופת שמירה)', phone = '', email = '', registration_answers = '{}'::jsonb, anonymized_at = now()`
  const companions = (await db.query(`UPDATE event_attendees SET name = 'נמחק (תקופת שמירה)', phone = '', email = '', registration_answers = '{}'::jsonb, anonymized_at = now()
    WHERE id IN (SELECT a.id ${COMPANIONS}) RETURNING id`)).length
  const registrants = (await db.query(`UPDATE event_attendees ${anonymize} WHERE id IN (SELECT a.id ${REGISTRANTS}) RETURNING id`)).length
  const answers = (await db.query(`UPDATE event_attendees SET registration_answers = jsonb_strip_nulls(jsonb_build_object('name', registration_answers->'name', 'phone', registration_answers->'phone'))
    WHERE id IN (SELECT a.id ${ANSWERS}) AND registration_answers - 'name' - 'phone' <> '{}'::jsonb RETURNING id`)).length
  const message_log = (await db.query(`DELETE ${MESSAGE_LOG} RETURNING id`)).length
  return { companions, registrants, answers, message_log }
}
