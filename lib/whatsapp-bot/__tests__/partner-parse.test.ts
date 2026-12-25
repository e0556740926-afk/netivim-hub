import { describe, it, expect } from "vitest";
import { partnerApproval, isPartnerJoinText, PARTNER_JOIN_PREFILL, partnerCommand, cityIn, coordinatorForCity, splitRoleOrg, israeliMobile, validEmail, stageOf, referralDecision, parseAge } from "../partner-parse";

describe("partners bot parsing", () => {
  it("recognises the join link text, also edited", () => {
    expect(isPartnerJoinText(PARTNER_JOIN_PREFILL)).toBe(true);
    expect(isPartnerJoinText("היי, אשמח להצטרף לשותפי נתיבים 🙂")).toBe(true);
    expect(isPartnerJoinText("אני רוצה להירשם לוועידת נתיבים")).toBe(false);
    expect(isPartnerJoinText("שלום")).toBe(false);
  });
  it("menu digits only when the menu is open", () => {
    expect(partnerCommand("2", true)).toBe("refer");
    expect(partnerCommand("2", false)).toBeNull();
    expect(partnerCommand("הלידים שלי")).toBe("my_leads");
    expect(partnerCommand("*תפריט*")).toBe("menu");
    expect(partnerCommand("דלג")).toBe("skip");
  });
  it("finds the city inside an address", () => {
    expect(cityIn("רחוב רבי עקיבא 10, בני ברק")).toBe("בני ברק");
    expect(cityIn("מאלעד")).toBe("אלעד");
    expect(cityIn("קריית שום מקום")).toBe("");
  });
  it("assigns the coordinator of the city's district", () => {
    const cs = [{ id: 1, area: "רכז קהילות מרכז" }, { id: 5, area: "רכז קהילות דרום" }, { id: 4, area: "צפון" }];
    expect(coordinatorForCity("בני ברק", cs)?.id).toBe(1);
    expect(coordinatorForCity("אשדוד", cs)?.id).toBe(5);
    expect(coordinatorForCity("חיפה", cs)?.id).toBe(4);
    expect(coordinatorForCity("ירושלים", cs)).toBeNull();
  });
  it("splits role and organisation", () => {
    expect(splitRoleOrg("רכז נוער, קהילת אור החיים")).toEqual({ role: "רכז נוער", org: "קהילת אור החיים" });
    expect(splitRoleOrg("רב קהילה")).toEqual({ role: "רב קהילה", org: "" });
  });
  it("validates phone, email and age", () => {
    expect(israeliMobile("050-123 4567")).toBe("0501234567");
    expect(israeliMobile("+972 52 1234567")).toBe("0521234567");
    expect(israeliMobile("03-1234567")).toBe("");
    expect(validEmail("a@b.co")).toBe(true);
    expect(validEmail("a@b")).toBe(false);
    expect(parseAge("בן 18")).toBe(18);
    expect(parseAge("לא יודע")).toBeNull();
  });
  it("maps the Salesforce status to a general stage", () => {
    expect(stageOf("pending", null)).toBe("pending");
    expect(stageOf("approved", null)).toBe("received");
    expect(stageOf("approved", "חדש")).toBe("received");
    expect(stageOf("approved", "בתהליך ייעוץ")).toBe("advising");
    expect(stageOf("approved", "הופנה למסגרת")).toBe("referred");
    expect(stageOf("approved", "התקבל למסגרת")).toBe("placed");
    expect(stageOf("approved", "לא פעיל / מושהה")).toBe("paused");
    expect(stageOf("rejected", "חדש")).toBe("rejected");
  });
  it("reads the coordinator's decision from a button or text", () => {
    expect(referralDecision("", "pref_ok:12")).toEqual({ ok: true, id: 12 });
    expect(referralDecision("", "pref_no:7")).toEqual({ ok: false, id: 7 });
    expect(referralDecision("אשר 12")).toEqual({ ok: true, id: 12 });
    expect(referralDecision("לא רלוונטי 12")).toEqual({ ok: false, id: 12 });
    expect(referralDecision("אשר")).toBeNull();
  });
  it("reads the coordinator's approval of a waiting partner", () => {
    expect(partnerApproval("", "pp_ok:45")).toEqual({ id: 45 });
    expect(partnerApproval("אשר שותף 45")).toEqual({ id: 45 });
    expect(partnerApproval("אשר 45")).toBeNull();
  });
});
