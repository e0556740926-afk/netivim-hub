// Keyword search over the portal knowledge (kb.json), for the partners bot.
// No AI and no I/O: Hebrew normalisation (niqqud, geresh, one-letter
// prefixes), a small synonym table, and BM25 ranking. Below a minimum score
// the caller says "not found" and forwards the question to the coordinator.
import kbData from "./kb.json";

export type KbEntry = { kind: "faq" | "item" | "section"; track: string; title: string; body: string };
export type KbTrack = { slug: string; label: string; headline: string; intro: string; items: string[]; faq: string[] };
export type Kb = { tracks: KbTrack[]; entries: KbEntry[] };
export type Hit = { entry: KbEntry; score: number; /** Share of the question's words found in the entry (0–1). */ coverage: number };

export const KB = kbData as unknown as Kb;

const STOP = new Set(["של", "על", "את", "עם", "זה", "זו", "זאת", "יש", "אין", "מה", "מי", "איך", "האם", "אם", "גם", "או", "כל", "לא",
  "כן", "אני", "אתה", "הוא", "היא", "הם", "אנחנו", "לי", "לו", "לה", "להם", "לנו", "שלי", "שלו", "שלה", "רק", "עוד", "כמה", "יותר",
  "פחות", "אפשר", "צריך", "רוצה", "רוצים", "ממש", "קצת", "בבקשה", "תודה", "שלום", "היי", "אשמח", "לדעת", "תגיד", "תגידו", "לשאול",
  "שאלה", "יודע", "יודעים", "בן", "בת", "אחד", "אחת", "מישהו", "ולא", "וגם", "אז", "כי", "אבל", "עד", "אחרי", "לפני", "בין", "אצל",
  "הזה", "הזאת", "האלה", "אלה", "אלו", "היה", "יהיה", "להיות", "שם", "פה", "כאן", "מתי", "איפה", "למה", "כדי", "יכול", "יכולים"]);

/** Same word, other spellings: each group's words are expanded to each other in the query. */
const SYNONYMS: string[][] = [
  ["הסדר", "ישיבת הסדר", "ישיבות הסדר", "הסדרניק"],
  ["מכינה", "מכינות", "קדם צבאית", "קדם צבאי"],
  ["תומכל", "תומכי לחימה", "תומך לחימה", "תומכ"],
  ["קרבי", "לוחם", "לוחמים", "קרב", "קרביות"],
  ["טכנולוגי", "טכנולוגיה", "טכנולוגיות", "הייטק", "מחשבים", "תכנות", "מתכנת", "סייבר"],
  ["הנדסאי", "הנדסאים", "הנדסאות"],
  ["אקדמיה", "אקדמי", "תואר", "תארים", "אוניברסיטה", "מכללה", "סטודנט"],
  ["עלות", "עולה", "מחיר", "כסף", "תשלום", "משלם", "משלמים", "שכר לימוד", "מימון", "מלגה", "מלגות"],
  ["קבלה", "מתקבלים", "להתקבל", "תנאי קבלה", "ראיון", "מבחן", "מיון", "גיבוש"],
  ["גיל", "גילאים", "בגיל", "מגיל"],
  ["פרופיל", "פרופיל רפואי"],
  ["בגרות", "בגרויות", "לימודי ליבה", "ליבה", "אנגלית"],
  ["פנימייה", "פנימיה", "לינה", "מגורים", "לישון"],
  ["נשוי", "נשואים", "אברך", "אברכים", "משפחה"],
  ["קבע", "התחייבות", "שירות קבע"],
  ["חשמונאים", "חטיבת חשמונאים", "חשמונאי"],
  ["נצח יהודה", "נצח", "כפיר"],
  ["תיכונית", "תיכוניות", "ישיבה תיכונית", "תיכון", "תיכונים"],
  ["משלת", "תעסוקה", "עבודה", "אחרי השירות", "שחרור"],
  ["כמה זמן", "משך", "שנים", "חודשים", "אורך"],
  ["טלפון", "סמארטפון", "פלאפון", "טלפון כשר"],
];

/** Acronyms, spelled out before searching (after normalisation, so without the geresh). */
const ACRONYMS: Record<string, string> = {
  "תומכל": "תומך לחימה", "תומכי": "תומך", "צהל": "צבא", "חיר": "חיר רגלים", "דחש": "דחש דחיית שירות",
  "מלשב": "מלשב מועמד לשירות ביטחון", "מלשבים": "מלשב מועמד לשירות ביטחון", "הייטק": "הייטק טכנולוגי",
};

const PREFIXES = ["וש", "וה", "וב", "ול", "ומ", "שה", "שב", "של", "שמ", "כש", "מה", "לה", "בה", "ו", "ה", "ב", "ל", "מ", "ש", "כ"];

export function normalizeHe(s: string): string {
  return String(s || "").toLowerCase()
    .replace(/[\u0591-\u05C7]/g, "") // niqqud & cantillation
    .replace(/[״׳"'`]/g, "")          // תומכ"ל → תומכל, חי״ר → חיר
    .replace(/[־–—-]/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ").trim();
}

/** Forms a word is indexed under: itself, without a one/two-letter prefix, and without a plural ending. */
export function stems(w: string): string[] {
  const out = new Set<string>([w]);
  for (const p of PREFIXES) if (w.startsWith(p) && w.length - p.length >= 3) { out.add(w.slice(p.length)); break; }
  for (const x of [...out]) {
    if (x.length >= 5 && /(ים|ות)$/.test(x)) out.add(x.slice(0, -2));
    if (x.length >= 4 && /ה$/.test(x)) out.add(x.slice(0, -1));
  }
  return [...out];
}

/** Words of a text (stop words dropped), each with the forms it may appear under. */
export function wordGroups(s: string): string[][] {
  const words = normalizeHe(s).split(" ").flatMap(w => (ACRONYMS[w] ? ACRONYMS[w].split(" ") : [w])).filter(w => w.length >= 2 && !STOP.has(w));
  return words.map(w => stems(w).filter(x => x.length >= 2 && !STOP.has(x))).filter(g => g.length);
}

export function tokens(s: string): string[] {
  return wordGroups(s).flat();
}

const SYN_INDEX: Map<string, string[]> = (() => {
  const m = new Map<string, string[]>();
  for (const g of SYNONYMS) {
    const toks = [...new Set(g.flatMap(tokens))];
    for (const t of toks) m.set(t, [...new Set([...(m.get(t) || []), ...toks])]);
  }
  return m;
})();

/** Which track a question is about, from its words (null = not clear). */
export function trackOf(text: string): string | null {
  const t = normalizeHe(text);
  if (/הסדר/.test(t)) return "yeshivot-hesder";
  if (/מכינ/.test(t)) return "mechinot";
  if (/תיכונ/.test(t)) return "yeshivot-tichoniot";
  if (/(אקדמ|תואר|עתודה|דחש)/.test(t)) return "sherut-akademi";
  if (/(טכנולוג|הנדסאי|הייטק|קודקוד|סייבר|מחשב)/.test(t)) return "sherut-technologi";
  if (/(קרבי|לוחם|תומכ|חשמונא|נצח יהודה|גדוד|פרופיל|שירות צבאי|צהל|גיוס)/.test(t)) return "sherut";
  return null;
}

type Doc = { entry: KbEntry; tf: Map<string, number>; len: number };
let cache: { docs: Doc[]; df: Map<string, number>; avg: number; kb: Kb } | null = null;

function indexOf(kb: Kb) {
  if (cache && cache.kb === kb) return cache;
  const docs: Doc[] = kb.entries.map(entry => {
    // Title words count three times (FAQ questions and institution names are the best match).
    const toks = [...tokens(entry.title), ...tokens(entry.title), ...tokens(entry.title), ...tokens(entry.body)];
    const tf = new Map<string, number>();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    return { entry, tf, len: toks.length };
  });
  const df = new Map<string, number>();
  for (const d of docs) for (const t of d.tf.keys()) df.set(t, (df.get(t) || 0) + 1);
  const avg = docs.reduce((a, d) => a + d.len, 0) / Math.max(1, docs.length);
  cache = { docs, df, avg, kb };
  return cache;
}

export const MIN_SCORE = 4;

/** Close enough to answer with: most of the question's words are there, or a very strong match. */
export const goodHit = (h: Hit | undefined): h is Hit => !!h && h.score >= MIN_SCORE && (h.coverage >= 0.6 || h.score >= 10);

/**
 * The best entries for a question. `track` (the track the person is looking
 * at, or the one the question names) boosts that page's entries.
 */
export function searchKb(query: string, opts: { track?: string | null; limit?: number; kb?: Kb } = {}): Hit[] {
  const kb = opts.kb || KB;
  const { docs, df, avg } = indexOf(kb);
  // One group per word of the question: its own forms (weight 1) and its synonyms (0.6).
  // A word scores once — by its best form — so a word with many forms can't outweigh the others.
  const groups: Map<string, number>[] = [];
  const seen = new Set<string>();
  for (const forms of wordGroups(query)) {
    const key = forms[0];
    if (seen.has(key)) continue;
    seen.add(key);
    const g = new Map<string, number>();
    for (const f of forms) g.set(f, 1);
    for (const f of forms) for (const syn of SYN_INDEX.get(f) || []) if (!g.has(syn)) g.set(syn, 0.6);
    groups.push(g);
  }
  if (!groups.length) return [];
  const named = trackOf(query);
  const track = named || opts.track || null;
  const N = docs.length, k1 = 1.4, b = 0.7;
  const hits: Hit[] = [];
  for (const d of docs) {
    let score = 0, matched = 0;
    for (const g of groups) {
      let best = 0;
      for (const [t, w] of g) {
        const f = d.tf.get(t);
        if (!f) continue;
        const n = df.get(t) || 0;
        const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
        const s = w * idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.len / avg));
        if (s > best) best = s;
      }
      score += best;
      if (best) matched++;
    }
    if (!score) continue;
      // Several of the question's words in one entry beat one rare word.
    score *= 1 + 0.25 * Math.max(0, matched - 1);
    if (track && d.entry.track === track) score *= named ? 1.8 : 1.4;
    else if (named) score *= 0.6;
    if (d.entry.kind === "faq") score *= 1.15;
    // The exact name of an institution / program.
    const nt = normalizeHe(d.entry.title);
    if (nt.length >= 3 && normalizeHe(query).includes(nt)) score += 8;
    hits.push({ entry: d.entry, score, coverage: matched / groups.length });
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, opts.limit || 3);
}

export function trackBySlug(slug: string | null | undefined, kb: Kb = KB): KbTrack | null {
  return kb.tracks.find(t => t.slug === slug) || null;
}

export const portalUrl = (slug: string) => `https://netivimportal.org/portal/${slug}`;

/** One entry as a WhatsApp message (short, with a link to the full page). */
export function entryText(e: KbEntry, maxBody = 900): string {
  const body = e.body.length > maxBody ? e.body.slice(0, maxBody).replace(/\s+\S*$/, "") + "…" : e.body;
  return `*${e.title}*\n${body}\n\n📖 להרחבה: ${portalUrl(e.track)}`;
}

/** A track in one message: what it is, what's in it, the common questions (numbered) and the link. */
export function trackOverview(t: KbTrack): string {
  const items = t.items.length > 14 ? `${t.items.slice(0, 12).join(" · ")} ועוד ${t.items.length - 12}` : t.items.join(" · ");
  const faq = t.faq.slice(0, 6).map((q, i) => `${i + 1}. ${q}`).join("\n");
  return [`*${t.label}*`, t.headline, t.intro, items && `\n*במסלול:* ${items}`,
    faq && `\n*שאלות נפוצות* – השב מספר:\n${faq}`,
    `\nאפשר גם לכתוב שאלה חופשית, או שם של מסגרת.\n📖 העמוד המלא: ${portalUrl(t.slug)}`].filter(Boolean).join("\n");
}

/** The FAQ answer by its number in trackOverview's list. */
export function faqByIndex(slug: string, n: number, kb: Kb = KB): string | null {
  const t = trackBySlug(slug, kb);
  const q = t?.faq[n - 1];
  if (!q) return null;
  const e = kb.entries.find(x => x.kind === "faq" && x.track === slug && x.title === q);
  return e ? entryText(e) : null;
}

/** The answer to a free question, or null when nothing in the material is close enough. */
export function answerQuestion(query: string, track?: string | null, kb: Kb = KB): { text: string; track: string } | null {
  const hits = searchKb(query, { track, limit: 3, kb });
  // "מה זה תומכ״ל?" / "ספר לי על מכינות" — a general question about a track gets the track overview.
  const named = trackOf(query);
  const general = wordGroups(query).length <= 4 && /^(מה זה|מה זו|מה הם|מה הן|ספר|תספר|הסבר|תסביר|מידע|פרטים|יש מסלול|אילו|איזה מסלול|מסלול)/.test(normalizeHe(query).replace(/^(ו|ו?תגיד|ו?תגידו) /, ""));
  if (named && (general || !goodHit(hits[0]) || wordGroups(query).length <= 1)) {
    const t = trackBySlug(named, kb);
    if (t && !(hits[0] && hits[0].score >= 14 && hits[0].entry.kind !== "section" && !general)) return { text: trackOverview(t), track: named };
  }
  if (!goodHit(hits[0])) return null;
  const [a, b] = hits;
  let text = entryText(a.entry);
  // A second, nearly as good entry goes in as "see also".
  if (b && b.score >= a.score * 0.85 && b.entry.title !== a.entry.title) text += `\n\nאולי יעניין גם: *${b.entry.title}* – כתבו את השם כדי לקרוא.`;
  return { text, track: a.entry.track };
}
