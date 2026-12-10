import { describe, it, expect } from "vitest";
import { STAFF_TEMPLATES, tpl } from "@/lib/wa-templates";

describe("staff WhatsApp templates", () => {
  it("each body's variables are 1..n in order, never at the very start or end, and match its example", () => {
    for (const t of STAFF_TEMPLATES) {
      const vars = [...t.body.matchAll(/\{\{(\d+)\}\}/g)].map(m => Number(m[1]));
      expect(vars, t.name).toEqual(vars.map((_, i) => i + 1));
      expect(t.example.length, t.name).toBe(vars.length);
      expect(t.body.trim().startsWith("{{"), t.name).toBe(false);
      expect(t.body.trim().endsWith("}}"), t.name).toBe(false);
      expect(t.name).toMatch(/^[a-z0-9_]+$/);
    }
  });
  it("names are unique and buttons fit the limits", () => {
    expect(new Set(STAFF_TEMPLATES.map(t => t.name)).size).toBe(STAFF_TEMPLATES.length);
    for (const t of STAFF_TEMPLATES) for (const b of t.buttons || []) expect([...b.text].length).toBeLessThanOrEqual(25);
  });
  it("tpl() fills empty values with a dash", () => {
    expect(tpl("x", ["a", "", null, 3]).params).toEqual(["a", "—", "—", "3"]);
  });
});
