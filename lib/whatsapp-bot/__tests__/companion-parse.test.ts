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

import { parseCloudStatuses } from "@/lib/wa-cloud";
describe("cloud statuses", () => {
  it("reads delivered / read / failed receipts", () => {
    const body = { entry: [{ changes: [{ value: { statuses: [
      { id: "wamid.A", status: "delivered", timestamp: "1797100000" },
      { id: "wamid.B", status: "read", timestamp: "1797100100" },
      { id: "wamid.C", status: "failed", timestamp: "1797100200", errors: [{ code: 131026, title: "Message undeliverable" }] },
    ] } }] }] };
    const r = parseCloudStatuses(body);
    expect(r.map(x => x.status)).toEqual(["delivered", "read", "failed"]);
    expect(r[2].error).toBe("131026 Message undeliverable");
    expect(r[0].at?.getTime()).toBe(1797100000 * 1000);
  });
});

import { parseOutreachReply } from "../outreach-parse";
describe("typed RSVP", () => {
  it("typed button labels count", () => {
    expect(parseOutreachReply("אגיע בעזרת השם")).toBe("yes");
    expect(parseOutreachReply("לא אוכל להגיע")).toBe("no");
    expect(parseOutreachReply("איפה זה???")).toBe("other");
  });
});
