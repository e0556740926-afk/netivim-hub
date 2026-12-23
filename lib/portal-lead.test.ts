import { beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
const m = vi.hoisted(() => ({ create: vi.fn(), consent: vi.fn(), user: vi.fn(), sql: vi.fn() }));
vi.mock("@/lib/db", () => ({ default: m.sql }));
vi.mock("@/lib/leads-create", () => ({ createLead: m.create }));
vi.mock("@/lib/privacy", () => ({ recordMarketingConsent: m.consent }));
vi.mock("@/lib/auth-server", () => ({ currentUser: m.user }));
vi.mock("@/lib/referrals", () => ({ resolveReferral: vi.fn() }));
vi.mock("@/lib/email", () => ({})); vi.mock("@/lib/push", () => ({})); vi.mock("@/lib/whatsapp", () => ({}));
vi.mock("@/lib/schema", () => ({ hasColumn: vi.fn() })); vi.mock("@/lib/audit", () => ({ logAudit: vi.fn() }));
import { POST } from "@/app/api/leads/route";
import { PORTAL_SECTIONS } from "@/app/portal/sections";
import { buildPortalLead, campaignFromNotes } from "./portal-lead";

const send = (b: any) => POST(new Request("http://x/api/leads", { method: "POST", body: JSON.stringify(b) }) as any);
const ok = { portal_slug: "mechinot", name: "ישראל ישראלי", phone: "050-1234567", age: "18" };
beforeEach(() => {
  vi.clearAllMocks(); m.user.mockResolvedValue(null); m.create.mockResolvedValue({ lead: { id: 7, phone: "0501234567" } });
  m.sql.mockImplementation(async (s: TemplateStringsArray) => s.join("").includes("lead_sources") ? [{ id: "9" }] : [{ id: "1" }]);
});

describe("portal pages", () => {
  it("keeps the printed QR addresses", () => expect(PORTAL_SECTIONS.map(s => s.slug)).toEqual(
    ["yeshivot-tichoniot", "mechinot", "yeshivot-hesder", "sherut", "sherut-technologi", "sherut-akademi"]));
  it.each(PORTAL_SECTIONS.map(s => s.slug))("%s has the live form, and every picture exists", slug => {
    const h = readFileSync(`content/portal/${slug}.html`, "utf8");
    expect(h).toContain("<!--PORTAL_CONSENT-->"); expect(h).toContain("<!--PORTAL_FORM-->"); expect(h).not.toContain("תצוגת עיצוב");
    const files = [...h.matchAll(/\/portal-assets\/[\w.-]+/g)].map(x => x[0]); expect(files.length).toBeGreaterThan(3);
    for (const f of files) expect(existsSync("public" + f), f).toBe(true);
  });
});

describe("portal lead", () => {
  it.each(PORTAL_SECTIONS.map(s => [s.slug, s.title]))("%s reaches the lead pipeline with its page name", async (slug, title) => {
    const r = await send({ ...ok, portal_slug: slug, picked: ["חדוותא", "ברקאי"] });
    expect(r.status).toBe(200); expect(await r.json()).toEqual({ ok: true });
    expect(m.create).toHaveBeenCalledTimes(1);
    const lead = m.create.mock.calls[0][0];
    expect(lead).toMatchObject({ name: "ישראל ישראלי", phone: "0501234567", age: 18, source: "link", campaign: `פורטל: ${title}`, lead_source_id: 9, arrival_channel_id: 1, coordinator_id: null });
    expect(lead.notes).toBe(`פורטל: ${title}\nמתעניינים ב: חדוותא, ברקאי`); expect(campaignFromNotes(lead.notes)).toBe(`פורטל: ${title}`);
  });
  it("ignores an owner, event or referral sent by the visitor", async () => {
    await send({ ...ok, coordinator_id: 5, owner_name: "x", event_id: 2, contact_id: 3, status: "done", campaign: "y" });
    expect(m.create.mock.calls[0][0]).toMatchObject({ coordinator_id: null, owner_name: "", event_id: null, campaign: "פורטל: מכינות" });
    expect(m.create.mock.calls[0][0].contact_id).toBeUndefined();
  });
  it.each([[{ name: "" }], [{ phone: "123" }], [{ portal_slug: "nope" }]])("rejects %j", async bad => {
    const r = await send({ ...ok, ...bad }); expect(r.status).toBe(400); expect((await r.json()).field_error).toBeTruthy(); expect(m.create).not.toHaveBeenCalled();
  });
  it("drops a bot that filled the hidden field", async () => { expect((await send({ ...ok, website: "http://spam" })).status).toBe(200); expect(m.create).not.toHaveBeenCalled(); });
  it("records marketing consent only for an adult or a parent", async () => {
    await send({ ...ok, marketing_opt_in: true }); expect(m.consent).toHaveBeenCalledTimes(1);
    await send({ ...ok, age: "16", marketing_opt_in: true }); expect(m.consent).toHaveBeenCalledTimes(1);
    await send({ ...ok, age: "16", is_parent: true, marketing_opt_in: true }); expect(m.consent).toHaveBeenCalledTimes(2);
  });
  it("saves the lead even when the source lookup fails", async () => { m.sql.mockRejectedValue(new Error("db")); expect((await send(ok)).status).toBe(200); expect(m.create).toHaveBeenCalled(); });
  it("accepts +972 and drops a nonsense age", () => { const r: any = buildPortalLead({ ...ok, phone: "+972 50-123-4567", age: "3000" }); expect(r.lead).toMatchObject({ phone: "0501234567", age: null }); });
  it("leaves the older public forms unchanged", async () => {
    const r = await send({ name: "א", phone: "0501234567", source: "link", lead_source_id: 2 }); expect((await r.json()).lead.id).toBe(7);
    expect(m.create.mock.calls[0][0]).toEqual({ name: "א", phone: "0501234567", source: "link", lead_source_id: 2 });
  });
});
