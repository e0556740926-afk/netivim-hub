// Builds lib/partner-kb/kb.json — the knowledge the partners bot answers from —
// out of the six portal pages (content/portal/<slug>.html). No AI: the page
// text is cut into entries (FAQ pairs, institution cards, page sections) and
// lib/partner-kb/search.ts ranks them by keywords.
//
// Runs before every build (npm run build). If anything fails, the existing
// kb.json is kept and the build goes on.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(root, "content/portal");
const out = path.join(root, "lib/partner-kb/kb.json");

export const TRACKS = [
  { slug: "yeshivot-hesder", label: "ישיבות הסדר" },
  { slug: "mechinot", label: "מכינות קדם צבאיות" },
  { slug: "sherut", label: "שירות צבאי (קרבי ותומכ״ל)" },
  { slug: "sherut-technologi", label: "שירות טכנולוגי" },
  { slug: "sherut-akademi", label: "אקדמיה משולבת שירות" },
  { slug: "yeshivot-tichoniot", label: "ישיבות תיכוניות ותיכונים" },
];

const strip = s => String(s ?? "").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"')
  .replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
const isStr = v => typeof v === "string" && strip(v).length > 0;

/** Every top-level const/let of the page's main script, evaluated one by one (DOM code just fails and is skipped). */
function pageData(html) {
  const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  const js = scripts.sort((a, b) => b.length - a.length)[0] || "";
  const ctx = vm.createContext({});
  for (const part of js.split(/\n(?=const |let )/)) {
    try { vm.runInContext(part.replace(/^(const|let) /, "var "), ctx, { timeout: 200 }); } catch { /* DOM / runtime code */ }
  }
  return ctx;
}

/** [question, answer] pairs, also nested one level (grouped FAQs). */
function faqPairs(v) {
  const out = [];
  const walk = (x, depth) => {
    if (!Array.isArray(x) || depth > 2) return;
    if (x.length >= 2 && isStr(x[0]) && isStr(x[1]) && /[?？]/.test(x[0])) { out.push([strip(x[0]), strip(x[1])]); return; }
    if (x.length >= 2 && isStr(x[0]) && isStr(x[1]) && depth > 0) { out.push([strip(x[0]), strip(x[1])]); return; }
    for (const y of x) walk(y, depth + 1);
  };
  walk(v, 0);
  return out;
}

const LABEL_FIELDS = [["sub", ""], ["one", ""], ["line", ""], ["hook", ""], ["city", "איפה"], ["loc", "איפה"], ["age", "גיל"], ["dur", "משך"], ["len", "המסלול"], ["cost", "עלות"], ["adm", "קבלה"], ["head", ""]];

/** An institution / program card → title + lines of text. */
function itemText(o, group) {
  if (!o || typeof o !== "object" || Array.isArray(o) || !isStr(o.name)) return null;
  const lines = [];
  if (isStr(group)) lines.push(`סוג: ${strip(group)}`);
  for (const [k, label] of LABEL_FIELDS) if (isStr(o[k])) lines.push(label ? `${label}: ${strip(o[k])}` : strip(o[k]));
  if (isStr(o.desc)) lines.push(strip(o.desc));
  const pairs = (Array.isArray(o.f) ? o.f : []).filter(p => Array.isArray(p) && isStr(p[0]) && isStr(p[1]));
  for (const [k, v] of pairs) { const l = `${strip(k)}: ${strip(v)}`; if (!lines.includes(l)) lines.push(l); }
  for (const c of Array.isArray(o.c) ? o.c : []) {
    if (Array.isArray(c) && isStr(c[0])) { const items = c.slice(1).filter(isStr).map(strip); if (items.length) lines.push(`${strip(c[0])}: ${items.join("; ")}`); }
  }
  for (const c of Array.isArray(o.cols) ? o.cols : []) {
    if (c && isStr(c.t) && Array.isArray(c.li)) { const items = c.li.filter(isStr).map(strip); if (items.length) lines.push(`${strip(c.t)}: ${items.join("; ")}`); }
  }
  return { title: strip(o.name), body: [...new Set(lines)].join("\n") };
}

/** Tuples like ['hanoch','חנוך לנער','צפת',...,'desc',[[k,v]...]] (tichoniot) once mapped to objects in TR. */
function itemsOf(ctx, slug) {
  const out = [];
  // Group headings the page draws from o.g (the service page hard-codes them; the academy page has GN).
  const groups = slug === "sherut" ? ["קרבי", "תומך לחימה"] : Array.isArray(ctx.GN) ? ctx.GN : [];
  for (const key of ["TR", "M"]) for (const o of Array.isArray(ctx[key]) ? ctx[key] : []) { const it = itemText(o, groups[o?.g]); if (it) out.push(it); }
  // Army jobs on the service page: [group, job, unit, description]
  for (const j of Array.isArray(ctx.JB) ? ctx.JB : []) if (Array.isArray(j) && isStr(j[1]) && isStr(j[3])) out.push({ title: strip(j[1]), body: `${strip(j[0])}. ${strip(j[3])}` });
  // Study fields (technology page): [title, description, programs]
  for (const l of Array.isArray(ctx.LY) ? ctx.LY : []) if (Array.isArray(l) && isStr(l[0]) && isStr(l[1])) out.push({ title: strip(l[0]), body: strip(l[1]) });
  return out;
}

/** Visible page text, cut at h1/h2/h3 headings. Short or form-only sections are dropped. */
function sectionsOf(html) {
  let b = html.slice(Math.max(0, html.indexOf("<body")));
  b = b.replace(/<(script|style|svg|form|button|select)[\s\S]*?<\/\1>/g, " ");
  b = b.replace(/<(h[1-3])[^>]*>([\s\S]*?)<\/\1>/g, (_, __, t) => `\n\u0001${strip(t)}\u0002\n`);
  b = b.replace(/<\/(p|li|div|section|article|figcaption|dd|dt|blockquote)>/g, "\n").replace(/<br\s*\/?>/g, "\n");
  const text = strip(b.replace(/\n/g, "\u0003")).replace(/\u0003/g, "\n");
  const lines = text.split("\n").map(l => l.trim()).filter(Boolean);
  const out = []; let cur = null;
  for (const l of lines) {
    const h = l.match(/^\u0001(.*)\u0002$/);
    if (h) { if (cur) out.push(cur); cur = { title: h[1].trim(), body: [] }; continue; }
    if (cur && !cur.body.includes(l)) cur.body.push(l);
  }
  if (cur) out.push(cur);
  const SKIP = /^(נדבר\??|שאלות שחוזרות|שואלים אותנו|)$/;
  return out.map(s => ({ title: s.title, body: s.body.filter(l => l.length > 2 && !/^\d[\d-]{6,}$/.test(l)).join("\n") }))
    .filter(s => !SKIP.test(s.title) && s.body.length >= 30);
}

export function buildKb() {
  const entries = [];
  const tracks = [];
  for (const t of TRACKS) {
    const file = path.join(dir, `${t.slug}.html`);
    if (!fs.existsSync(file)) continue;
    const html = fs.readFileSync(file, "utf8");
    const ctx = pageData(html);
    const h1 = (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/) || [])[1];
    const lead = (html.match(/<h1[^>]*>[\s\S]*?<\/h1>\s*<p[^>]*>([\s\S]*?)<\/p>/) || [])[1];
    const faqs = [];
    for (const key of ["FAQ", "FQ", "FQA"]) for (const [q, a] of faqPairs(ctx[key])) if (!faqs.some(f => f[0] === q)) faqs.push([q, a]);
    const items = itemsOf(ctx, t.slug);
    tracks.push({ slug: t.slug, label: t.label, headline: strip(h1 || ""), intro: strip(lead || ""), items: [...new Set(items.filter(i => !ctx.JB || !ctx.JB.some(j => strip(j?.[1]) === i.title)).map(i => i.title))], faq: faqs.map(f => f[0]) });
    faqs.forEach(([q, a]) => entries.push({ kind: "faq", track: t.slug, title: q, body: a }));
    items.forEach(i => entries.push({ kind: "item", track: t.slug, title: i.title, body: i.body }));
    sectionsOf(html).forEach(s => entries.push({ kind: "section", track: t.slug, title: s.title, body: s.body }));
  }
  return { tracks, entries };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const kb = buildKb();
    if (kb.entries.length < 20) throw new Error(`only ${kb.entries.length} entries — keeping the old kb.json`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(kb, null, 1) + "\n");
    console.log(`[partner-kb] ${kb.tracks.length} tracks, ${kb.entries.length} entries → lib/partner-kb/kb.json`);
  } catch (e) {
    console.warn("[partner-kb] build skipped:", e instanceof Error ? e.message : e);
  }
}
