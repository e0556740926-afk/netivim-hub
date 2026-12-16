import { describe, expect, it } from "vitest";
import { greetingName, OUTREACH_NO, OUTREACH_YES, parseOutreachReply } from "../outreach-parse";

describe("parseOutreachReply", () => {
  it("reads the buttons by id, whatever the label", () => {
    expect(parseOutreachReply("✅ רשמו אותי", OUTREACH_YES)).toBe("yes");
    expect(parseOutreachReply("לא תודה", OUTREACH_NO)).toBe("no");
    expect(parseOutreachReply("", OUTREACH_YES)).toBe("yes");
  });
  it("accepts typed yes", () => {
    for (const t of ["1", " 1 ", "1️⃣", "*1*", "כן", "כן!", "אישור", "מאשר", "רשמו אותי", "✅ רשמו אותי", "תרשמו אותי", "כן תודה", "אשמח"]) expect(parseOutreachReply(t)).toBe("yes");
  });
  it("accepts typed no", () => {
    for (const t of ["2", "2️⃣", "לא", "לא.", "לא תודה", "לא רלוונטי", "לא מעוניין"]) expect(parseOutreachReply(t)).toBe("no");
  });
  it("everything else is other", () => {
    for (const t of ["", "איפה זה?", "12", "כן אבל מה השעה", "מי זה?", "3", "לא יודע עדיין", "הסר"]) expect(parseOutreachReply(t)).toBe("other");
    expect(parseOutreachReply(null)).toBe("other");
    expect(parseOutreachReply("1", "something_else")).toBe("yes");
  });
});

describe("greetingName", () => {
  it("drops placeholders", () => {
    expect(greetingName("שמעון")).toBe("שמעון");
    expect(greetingName("?")).toBe("");
    expect(greetingName("  ")).toBe("");
    expect(greetingName(null)).toBe("");
  });
});

import { isJoinLinkText, JOIN_PREFILL, OUTREACH_INFO } from "../outreach-parse";
describe("join link", () => {
  it("recognizes the prefilled text, also lightly edited", () => {
    expect(isJoinLinkText(JOIN_PREFILL)).toBe(true);
    expect(isJoinLinkText("היי אשמח לשמוע על יום החשיפה")).toBe(true);
    expect(isJoinLinkText("הרשמה ליום חשיפה")).toBe(true);
  });
  it("ignores other messages", () => {
    expect(isJoinLinkText("שלום")).toBe(false);
    expect(isJoinLinkText("מתי יום החשיפה?")).toBe(false);
    expect(isJoinLinkText("")).toBe(false);
  });
  it("more-details button / text", () => {
    expect(parseOutreachReply("", OUTREACH_INFO)).toBe("info");
    expect(parseOutreachReply("פרטים נוספים")).toBe("info");
  });
});

import { isVeidaJoinText } from "../outreach-parse";
import { VEIDA_JOIN_PREFILL, veidaInviteMessage, veidaJoinLink } from "@/lib/veida";

describe("conference bot link", () => {
  it("recognises the prefilled text and light edits", () => {
    expect(isVeidaJoinText(VEIDA_JOIN_PREFILL)).toBe(true);
    expect(isVeidaJoinText("היי אני רוצה להירשם לועידת נתיבים!")).toBe(true);
    expect(isVeidaJoinText("אשמח להירשם לוועידה")).toBe(true);
  });
  it("ignores cancellations, questions and other events", () => {
    expect(isVeidaJoinText("אני רוצה לבטל את ההרשמה לוועידה")).toBe(false);
    expect(isVeidaJoinText("איפה הוועידה? רוצה להירשם")).toBe(false);
    expect(isVeidaJoinText("היי, אשמח לשמוע על יום החשיפה לאקדמיה 🎓")).toBe(false);
    expect(isVeidaJoinText("רק אני")).toBe(false);
  });
  it("builds a sender-neutral invitation with the bot link", () => {
    const m = veidaInviteMessage({ name: "משה כהן", owner: "עידן גרסון" });
    expect(m.startsWith("שלום משה,")).toBe(true);
    expect(m).toContain("עידן גרסון הזמין אותך לוועידת נתיבים");
    expect(m).toContain(veidaJoinLink());
    expect(veidaJoinLink()).toBe(`https://wa.me/972559647983?text=${encodeURIComponent(VEIDA_JOIN_PREFILL)}`);
    expect(veidaInviteMessage({ name: "משה", owner: "" })).toContain("הוזמנת לוועידת נתיבים");
  });
});
