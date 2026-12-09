import { NextRequest, NextResponse } from "next/server";
import { normalizePhoneKey } from "@/lib/whatsapp";
import { parseCloudWebhook, verifySignature } from "@/lib/wa-cloud";
import { processIncoming } from "@/lib/whatsapp-bot/incoming";

/**
 * Meta (WhatsApp Cloud API) webhook — the official number's counterpart of
 * /api/whatsapp/webhook. Set in the app dashboard → WhatsApp → Configuration:
 *   Callback URL: https://netivimportal.org/api/whatsapp/cloud
 *   Verify token: the value of WA_CLOUD_VERIFY_TOKEN
 * GET is Meta's one-time handshake; POST carries messages and statuses and
 * is signed with the app secret (WA_CLOUD_APP_SECRET). Always answers 200
 * once the signature checks out, so Meta doesn't retry; duplicates are
 * dropped by message id downstream.
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const q = req.nextUrl.searchParams;
  const expected = process.env.WA_CLOUD_VERIFY_TOKEN;
  if (q.get("hub.mode") === "subscribe" && expected && q.get("hub.verify_token") === expected) {
    return new NextResponse(q.get("hub.challenge") || "", { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  return NextResponse.json({ error: "forbidden" }, { status: 403 });
}

export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (!verifySignature(raw, req.headers.get("x-hub-signature-256"), process.env.WA_CLOUD_APP_SECRET)) {
    return NextResponse.json({ error: "bad signature" }, { status: 401 });
  }
  let body: any;
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ ok: true }); }

  const ownId = process.env.WA_CLOUD_PHONE_NUMBER_ID;
  for (const m of parseCloudWebhook(body)) {
    if (ownId && m.phoneNumberId && m.phoneNumberId !== ownId) continue; // another number of the same app
    const phoneKey = normalizePhoneKey(m.from);
    if (!phoneKey) continue;
    try {
      await processIncoming({
        phoneKey, input: m.input, waMessageId: m.id, senderName: m.name,
        ownPhone: null, rawType: m.type, rawMessage: m.raw,
      });
    } catch (e) {
      console.error("[wa-cloud] incoming", e instanceof Error ? e.message : e);
    }
  }
  return NextResponse.json({ ok: true });
}
