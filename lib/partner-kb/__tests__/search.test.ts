import { describe, it, expect } from "vitest";
import { answerQuestion, faqByIndex, searchKb, goodHit, normalizeHe, tokens, KB, trackOf } from "../search";

const top = (q: string) => searchKb(q, { limit: 1 })[0];

describe("partner knowledge search", () => {
  it("has all six tracks with content", () => {
    expect(KB.tracks.map(t => t.slug).sort()).toEqual(["mechinot", "sherut", "sherut-akademi", "sherut-technologi", "yeshivot-hesder", "yeshivot-tichoniot"]);
    for (const t of KB.tracks) expect(KB.entries.filter(e => e.track === t.slug).length, t.slug).toBeGreaterThan(5);
  });
  it("normalises geresh, niqqud and prefixes", () => {
    expect(normalizeHe('תומכ"ל חי״ר')).toBe("תומכל חיר");
    expect(tokens("בישיבות")).toContain("ישיבות");
    expect(tokens("לתומך לחימה")).toContain("תומך");
  });
  it("finds the FAQ answer for common questions", () => {
    expect(top("כמה עולה ישיבת הסדר?")?.entry.title).toBe("כמה זה עולה לנו?");
    expect(top("מה זה שנת משימה")?.entry.title).toBe("מה זו שנת משימה?");
    expect(top("מה ההבדל בין קלאסית לפתוחה")?.entry.kind).toBe("faq");
    expect(top("מה עם טלפון כשר בישיבה")?.entry.title).toBe("מה קורה עם הטלפון?");
  });
  it("finds an institution by its name", () => {
    expect(top("קודקוד")?.entry.title).toBe("קודקוד");
    expect(top("איזה ישיבה תיכונית יש בבני ברק")?.entry.title).toContain("בני ברק");
  });
  it("answers a general question about a track with the track overview", () => {
    expect(trackOf("מה זה תומכ\"ל")).toBe("sherut");
    expect(answerQuestion("ספר לי על מכינות")?.text).toContain("*מכינות קדם צבאיות*");
  });
  it("says nothing when the material doesn't cover the question", () => {
    expect(answerQuestion("מה מזג האוויר מחר")).toBeNull();
    expect(answerQuestion("מתי הוועידה")).toBeNull();
    expect(goodHit(top("פיצה"))).toBe(false);
  });
  it("answers a numbered FAQ of a track with a link to the page", () => {
    const a = faqByIndex("mechinot", 1);
    expect(a).toContain("netivimportal.org/portal/mechinot");
    expect(faqByIndex("mechinot", 99)).toBeNull();
  });
});
