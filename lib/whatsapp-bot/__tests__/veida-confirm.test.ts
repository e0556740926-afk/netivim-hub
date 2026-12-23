import { describe, it, expect } from "vitest";
import { parseVeidaConfirm } from "../outreach-parse";
import { VEIDA_TEMPLATES, toComponents } from "../../wa-templates";

describe("parseVeidaConfirm", () => {
  it("buttons", () => {
    expect(parseVeidaConfirm("מאשר/ת הגעה", "veida_ok")).toBe("yes");
    expect(parseVeidaConfirm("לא אוכל להגיע", "veida_cancel")).toBe("no");
    expect(parseVeidaConfirm("אגיע", "outreach_yes")).toBe("other");
  });
  it("typed words, never digits or questions", () => {
    expect(parseVeidaConfirm("מאשר הגעה")).toBe("yes");
    expect(parseVeidaConfirm("לא אוכל להגיע")).toBe("no");
    for (const t of ["1", "2", "איפה החניה?", "פרטים", ""]) expect(parseVeidaConfirm(t)).toBe("other");
  });
});
describe("conference templates", () => {
  it("stay inside Meta's limits", () => {
    for (const d of VEIDA_TEMPLATES) {
      const c = toComponents(d, "h");
      expect(c.map((x: any) => x.type)).toEqual(["HEADER", "BODY", "FOOTER", "BUTTONS"]);
      expect(d.body.length).toBeLessThanOrEqual(1024);
      for (const b of d.buttons!) expect([...b.text].length).toBeLessThanOrEqual(25);
    }
  });
});
