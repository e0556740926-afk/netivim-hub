import { describe, it, expect, beforeEach } from "vitest";
import { handlePartnerTurn, type PartnerDeps, type Partner, type PartnerSession } from "../partner-bot";

function world() {
  const w = {
    session: null as PartnerSession,
    partner: null as Partner | null,
    referrals: [] as any[],
    notified: [] as string[],
    forwarded: [] as string[],
    t: Date.parse("2026-12-25T10:00:00Z"),
  };
  const coord = { id: 1, name: "חיים שפר", phone: "0501111111" };
  const deps: PartnerDeps = {
    now: () => new Date(w.t),
    getSession: async () => w.session,
    setSession: async (state, draft) => { w.session = { state, draft: JSON.parse(JSON.stringify(draft)), updatedAt: w.t }; },
    findPartner: async () => w.partner,
    coordinator: async (id, city) => (id === 1 || /בני ברק/.test(city || "") ? coord : null),
    office: async () => ({ name: "צוות נתיבים", phone: "0509999999" }),
    savePartner: async j => (w.partner = { id: 77, name: j.name, role: j.role, org: j.org, city: j.city, email: j.email, phone: "0521234567", coordinatorId: /בני ברק/.test(j.city) ? 1 : null }),
    notifyNewPartner: async (p, c) => { w.notified.push(`joined:${p.name}:${c?.name || "office"}`); },
    createReferral: async (p, r, cid) => { w.referrals.push({ ...r, cid, status: "pending" }); return w.referrals.length; },
    notifyReferral: async (id, p, r, c) => { w.notified.push(`ref:${id}:${r.name}:${c?.name}`); },
    listReferrals: async () => w.referrals.map((r, i) => ({ id: i + 1, name: r.name, status: r.status, sfStatus: r.sf || null, createdAt: "2026-12-20T10:00:00Z" })),
    forwardQuestion: async (_p, _c, q) => { w.forwarded.push(q); return true; },
  };
  const say = async (text: string, buttonId: string | null = null, joinText = false) =>
    handlePartnerTurn(deps, { phoneKey: "972521234567", senderName: "משה לוי", joinText }, { text, buttonId });
  return { w, say };
}

describe("partners bot conversation", () => {
  let t: ReturnType<typeof world>;
  beforeEach(() => { t = world(); });

  it("ignores unknown numbers that aren't joining", async () => {
    expect(await t.say("שלום")).toBeNull();
  });

  it("joins: name → role → city → email → confirm → coordinator notified", async () => {
    let r = await t.say("שלום, אני רוצה להצטרף לקהילת שותפי נתיבים", null, true);
    expect(r![0].text).toContain("מה השם המלא שלך");
    expect(r![0].buttons?.[0].id).toBe("p_name_ok");
    r = await t.say("כן, משה לוי", "p_name_ok");
    expect(r![0].text).toContain("מה התפקיד");
    r = await t.say("רכז נוער, קהילת אור החיים");
    expect(r![0].text).toContain("באיזו עיר");
    r = await t.say("רחוב חזון איש 5, בני ברק");
    expect(r![0].text).toContain("מייל");
    r = await t.say("לא מייל");
    expect(r![0].text).toContain("לא תקינה");
    r = await t.say("moshe@example.com");
    expect(r![0].text).toContain("רכז נוער, קהילת אור החיים");
    expect(r![0].text).toContain("privacy");
    r = await t.say("", "p_yes");
    expect(r![0].text).toContain("חיים שפר");
    expect(r![1].text).toContain("שותפי נתיבים");
    expect(t.w.partner?.city).toBe("בני ברק");
    expect(t.w.notified).toEqual(["joined:משה לוי:חיים שפר"]);
  });

  it("a partner opening the join link again just gets the menu", async () => {
    t.w.partner = { id: 1, name: "משה לוי", role: "", org: "", city: "בני ברק", email: "", phone: "", coordinatorId: 1 };
    const r = await t.say("שלום, אני רוצה להצטרף לקהילת שותפי נתיבים", null, true);
    expect(r![0].text).toContain("כבר חלק");
  });

  describe("as a partner", () => {
    beforeEach(() => { t.w.partner = { id: 1, name: "משה לוי", role: "רכז נוער", org: "", city: "בני ברק", email: "", phone: "0521234567", coordinatorId: 1 }; });

    it("refers a young man step by step and the coordinator gets it", async () => {
      let r = await t.say("תפריט");
      expect(r![0].list?.rows.length).toBe(4);
      r = await t.say("2");
      expect(r![0].text).toContain("השם המלא של הבחור");
      r = await t.say("יוסי כהן");
      r = await t.say("0501234");
      expect(r![0].text).toContain("נייד");
      r = await t.say("050-1234567");
      r = await t.say("מאלעד");
      r = await t.say("", "p_skip");
      expect(r![0].text).toContain("חשוב שהרכז ידע");
      r = await t.say("מתעניין בהסדר");
      expect(r![0].text).toContain("יוסי כהן");
      expect(r![0].text).toContain("מסכים");
      r = await t.say("", "p_yes");
      expect(r![0].text).toContain("עברה לרכז שלך, *חיים שפר*");
      expect(t.w.referrals[0]).toMatchObject({ name: "יוסי כהן", phone: "0501234567", city: "אלעד", age: null, notes: "מתעניין בהסדר", cid: 1 });
      expect(t.w.notified).toEqual(["ref:1:יוסי כהן:חיים שפר"]);
    });

    it("takes a referral written in one line", async () => {
      const r = await t.say("ליד: יוסי כהן 050-1234567 בן 18 מאלעד");
      expect(r![0].text).toContain("חשוב שהרכז ידע");
    });

    it("shows the status of the referrals in general steps", async () => {
      t.w.referrals.push({ name: "יוסי כהן", status: "approved", sf: "בתהליך ייעוץ" }, { name: "דוד לוי", status: "pending" });
      const r = await t.say("הלידים שלי");
      expect(r![0].text).toContain("יוסי כהן* – 💬 בתהליך ייעוץ");
      expect(r![0].text).toContain("דוד לוי* – ⏳ ממתין לרכז");
    });

    it("answers from the portal material, by track and by FAQ number", async () => {
      let r = await t.say("1");
      expect(r![0].list?.rows.length).toBe(6);
      r = await t.say("", "track:mechinot");
      expect(r![0].text).toContain("שאלות נפוצות");
      r = await t.say("1");
      expect(r![0].text).toContain("netivimportal.org/portal/mechinot");
      r = await t.say("כמה עולה ישיבת הסדר?");
      expect(r![0].text).toContain("₪");
    });

    it("forwards what the material doesn't cover to the coordinator", async () => {
      const r = await t.say("מה מזג האוויר מחר בירושלים?");
      expect(r![0].text).toContain("העברתי את השאלה");
      expect(t.w.forwarded).toEqual(["מה מזג האוויר מחר בירושלים?"]);
    });

    it("cancel leaves a flow", async () => {
      await t.say("להפנות בחור");
      const r = await t.say("ביטול");
      expect(r![0].text).toBe("בוטל.");
      expect(t.w.session?.state).toBe("menu");
    });
  });
});
