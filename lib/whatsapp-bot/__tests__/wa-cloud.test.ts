import { describe, expect, it } from "vitest";
import { createHmac } from "crypto";
import {
  buttonsPayloadCloud, clip, cloudTo, parseCloudWebhook, templateParam, templatePayload, verifySignature,
} from "../../wa-cloud";

describe("cloudTo", () => {
  it("normalizes Israeli numbers to digits with 972", () => {
    expect(cloudTo("055-964-7983")).toBe("972559647983");
    expect(cloudTo("+972 55 964 7983")).toBe("972559647983");
    expect(cloudTo("559647983")).toBe("972559647983");
    expect(cloudTo("972559647983@c.us")).toBe("972559647983");
    expect(cloudTo("00972559647983")).toBe("972559647983");
    expect(cloudTo("123")).toBeNull();
    expect(cloudTo(null)).toBeNull();
  });
});

describe("payloads", () => {
  it("clips reply-button titles to 20 characters and keeps at most 3", () => {
    const p: any = buttonsPayloadCloud("972500000000", "גוף", [
      { id: "a", label: "כפתור עם שם ארוך מאוד מאוד מאוד" }, { id: "b", label: "ב" }, { id: "c", label: "ג" }, { id: "d", label: "ד" },
    ], "אפשר גם לכתוב");
    const btns = p.interactive.action.buttons;
    expect(btns).toHaveLength(3);
    expect([...btns[0].reply.title].length).toBeLessThanOrEqual(20);
    expect(btns[0].reply.id).toBe("a");
    expect(p.interactive.footer.text).toBe("אפשר גם לכתוב");
  });
  it("template variables have no newlines", () => {
    expect(templateParam("שורה 1\nשורה 2\n\nשורה 3")).toBe("שורה 1 · שורה 2 · שורה 3");
    expect(templateParam("")).toBe("—");
    const t: any = templatePayload("972500000000", "netivim_update", "he", ["שלום\nעולם"]);
    expect(t.template.components[0].parameters[0].text).toBe("שלום · עולם");
    expect(t.template.language.code).toBe("he");
  });
  it("clip keeps short strings", () => { expect(clip("abc", 5)).toBe("abc"); expect(clip("abcdef", 5)).toBe("abcd…"); });
});

describe("verifySignature", () => {
  const raw = '{"a":1}', secret = "s3cret";
  const sig = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
  it("accepts the right signature only", () => {
    expect(verifySignature(raw, sig, secret)).toBe(true);
    expect(verifySignature(raw + " ", sig, secret)).toBe(false);
    expect(verifySignature(raw, sig, "other")).toBe(false);
    expect(verifySignature(raw, null, secret)).toBe(false);
    expect(verifySignature(raw, sig, undefined)).toBe(false);
  });
});

describe("parseCloudWebhook", () => {
  const wrap = (messages: any[], extra: any = {}) => ({ entry: [{ changes: [{ value: {
    metadata: { phone_number_id: "157" }, contacts: [{ wa_id: "972501234567", profile: { name: "דוד" } }], messages, ...extra } }] }] });
  it("reads text", () => {
    const [m] = parseCloudWebhook(wrap([{ from: "972501234567", id: "wamid.1", type: "text", text: { body: "שלום" } }]));
    expect(m).toMatchObject({ from: "972501234567", id: "wamid.1", name: "דוד", phoneNumberId: "157" });
    expect(m.input).toEqual({ text: "שלום", buttonId: null, stanzaId: null, kind: "text" });
  });
  it("reads interactive button replies with their id", () => {
    const [m] = parseCloudWebhook(wrap([{ from: "972501234567", id: "wamid.2", type: "interactive", context: { id: "wamid.0" },
      interactive: { type: "button_reply", button_reply: { id: "outreach_yes", title: "✅ רשמו אותי" } } }]));
    expect(m.input).toEqual({ text: "✅ רשמו אותי", buttonId: "outreach_yes", stanzaId: "wamid.0", kind: "button" });
  });
  it("reads template quick-reply buttons by payload", () => {
    const [m] = parseCloudWebhook(wrap([{ from: "972501234567", id: "wamid.3", type: "button", button: { payload: "outreach_no", text: "לא תודה" } }]));
    expect(m.input?.buttonId).toBe("outreach_no");
  });
  it("gives no input for voice/image, and skips status-only bodies", () => {
    const [m] = parseCloudWebhook(wrap([{ from: "972501234567", id: "wamid.4", type: "audio", audio: { id: "x" } }]));
    expect(m.input).toBeNull();
    expect(parseCloudWebhook({ entry: [{ changes: [{ value: { statuses: [{ id: "wamid.1", status: "read" }] } }] }] })).toEqual([]);
    expect(parseCloudWebhook(null)).toEqual([]);
  });
});
