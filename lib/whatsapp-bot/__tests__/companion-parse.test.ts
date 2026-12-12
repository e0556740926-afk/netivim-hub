import { describe, it, expect } from "vitest";
import { parseCompanionAnswer, parseCompanionDetails } from "../companion-parse";

describe("companion answer", () => {
  it("buttons and typed words", () => {
    expect(parseCompanionAnswer("", "companion_yes")).toBe("yes");
    expect(parseCompanionAnswer("", "companion_no")).toBe("no");
    expect(parseCompanionAnswer("רק אני")).toBe("no");
    expect(parseCompanionAnswer("כן")).toBe("yes");
    expect(parseCompanionAnswer("מה השעה?")).toBe("other");
  });
});

describe("companion details", () => {
  it("one line with commas", () => {
    expect(parseCompanionDetails("ישראל ישראלי, רכז נוער, 050-123-4567")).toEqual({ name: "ישראל ישראלי", role: "רכז נוער", phone: "0501234567" });
  });
  it("lines with labels, phone first", () => {
    expect(parseCompanionDetails("טלפון: +972 52 765 4321\nשם: משה כהן\nתפקיד: מנהל מחלקה")).toEqual({ name: "משה כהן", role: "מנהל מחלקה", phone: "0527654321" });
  });
  it("no role is fine", () => {
    expect(parseCompanionDetails("דוד לוי 0541112233")?.name).toBe("דוד לוי");
  });
  it("no phone or no name → null", () => {
    expect(parseCompanionDetails("דוד לוי, רכז")).toBeNull();
    expect(parseCompanionDetails("0541112233")).toBeNull();
  });
});
