import { NextRequest, NextResponse } from "next/server";
import { normalizePhoneKey } from "@/lib/whatsapp";
import { cloudCall, ensureWabaSubscribed, parseCloudStatuses, parseCloudWebhook, verifySignature, wabaId } from "@/lib/wa-cloud";
import sql from "@/lib/db";
import { syncTemplates } from "@/lib/wa-templates";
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
    // Each dashboard "verify and save" also makes sure the WhatsApp account is
    // subscribed to the app (no subscription = no incoming messages), and records what Meta says.
    await diagnose().catch(() => {});
    return new NextResponse(q.get("hub.challenge") || "", { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  return NextResponse.json({ error: "forbidden" }, { status: 403 });
}

export async function POST(req: NextRequest) {
  const raw = await req.text();
  if (!verifySignature(raw, req.headers.get("x-hub-signature-256"), process.env.WA_CLOUD_APP_SECRET || process.env.A_CLOUD_APP_SECRET)) { // A_… = the name it was saved under in Netlify
    await diag("bad_signature", `len=${raw.length} sig=${req.headers.get("x-hub-signature-256") ? "yes" : "no"}`);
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
  // Delivery / read receipts for what we sent (matched by Meta's message id). Best-effort.
  for (const st of parseCloudStatuses(body)) {
    try {
      const at = st.at || new Date();
      if (st.status === "delivered") await sql`UPDATE whatsapp_messages SET delivered_at = COALESCE(delivered_at, ${at}) WHERE wa_message_id = ${st.id} AND direction = 'out'`;
      else if (st.status === "read") await sql`UPDATE whatsapp_messages SET read_at = COALESCE(read_at, ${at}), delivered_at = COALESCE(delivered_at, ${at}) WHERE wa_message_id = ${st.id} AND direction = 'out'`;
      else if (st.status === "failed") await sql`UPDATE whatsapp_messages SET status = 'failed', failed_reason = ${(st.error || "failed").slice(0, 300)} WHERE wa_message_id = ${st.id} AND direction = 'out'`;
    } catch (e) {
      console.error("[wa-cloud] status", e instanceof Error ? e.message : e);
    }
  }
  return NextResponse.json({ ok: true });
}

async function diag(kind: string, note: string) {
  await sql`INSERT INTO wa_diag (kind, note) VALUES (${kind}, ${note.slice(0, 2000)})`.catch(() => {});
}

/** Subscription + number status, straight from Meta (no secrets stored). */
async function diagnose() {
  const sub = await ensureWabaSubscribed();
  const apps = await cloudCall(`${wabaId()}/subscribed_apps`, undefined, 8000);
  const num = await cloudCall(`${process.env.WA_CLOUD_PHONE_NUMBER_ID}?fields=display_phone_number,status,verified_name,name_status,platform_type,code_verification_status,quality_rating`, undefined, 8000);
  await diag("subscribe", JSON.stringify({ sub, apps: apps.ok ? apps.data : apps.error, number: num.ok ? num.data : num.error }));
  await diag("templates", JSON.stringify(await syncTemplates()));
}
