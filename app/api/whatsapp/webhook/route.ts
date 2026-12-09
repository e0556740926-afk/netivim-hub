import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { normalizePhoneKey } from "@/lib/whatsapp";
import { extractInput } from "@/lib/whatsapp-bot/extract";
import { processIncoming } from "@/lib/whatsapp-bot/incoming";

/**
 * Green API calls this URL (set in the instance settings, outside this
 * codebase) for every WhatsApp event on the connected number.
 *
 * - Authenticated by WHATSAPP_WEBHOOK_TOKEN: Green API's "webhookUrlToken"
 *   arrives as `Authorization: Bearer <token>`; `?token=` also works.
 * - Private chats only (groups are ignored).
 * - Registered staff (phone in users / coordinators) talk to the bot when
 *   WHATSAPP_BOT_ENABLED=true and the bot is enabled in its settings screen.
 * - A message from a lead is logged against the lead, as before.
 * - Anything else is ignored and NOT stored — the connected number may be
 *   someone's personal phone.
 * Always answers 200 so Green API doesn't retry; duplicates are dropped
 * by idMessage.
 */
const ok = () => NextResponse.json({ ok: true });

function authorized(req: NextRequest): boolean {
  const expected = process.env.WHATSAPP_WEBHOOK_TOKEN;
  if (!expected) return false;
  const header = req.headers.get("authorization") || "";
  const given = header.replace(/^Bearer\s+/i, "") || req.nextUrl.searchParams.get("token") || "";
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}


export async function POST(req: NextRequest) {
  if (!authorized(req)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: any;
  try { body = await req.json(); } catch { return ok(); }
  const chatId: string | undefined = body?.senderData?.chatId;
  if (!chatId || !chatId.endsWith("@c.us")) return ok(); // private chats only

  // Normal case: someone writes to the connected number. Special case: the
  // owner of the connected number writes in WhatsApp's "message yourself"
  // chat — Green API reports that as outgoingMessageReceived with the chat
  // being the instance's own number. Bot replies are sent through the API
  // (outgoingAPIMessageReceived), so they never loop back here.
  // Only the instance this site is configured for. After a number switch the
  // old instance may still point its webhook here — its chats (someone's
  // personal WhatsApp) must never reach the bot.
  const instanceId = body?.instanceData?.idInstance;
  if (process.env.GREENAPI_ID_INSTANCE && instanceId != null && String(instanceId) !== String(process.env.GREENAPI_ID_INSTANCE)) return ok();
  const ownWid: string | undefined = body?.instanceData?.wid;
  const selfChat = body?.typeWebhook === "outgoingMessageReceived" && !!ownWid && chatId === ownWid;
  if (body?.typeWebhook !== "incomingMessageReceived" && !selfChat) return ok();
  const input = extractInput(body?.messageData);
  const waMessageId: string | undefined = body?.idMessage;
  const phoneKey = normalizePhoneKey(chatId.replace("@c.us", ""));
  if (!phoneKey) return ok();

  await processIncoming({
    phoneKey, input, waMessageId, senderName: body?.senderData?.senderName || null,
    ownPhone: ownWid ? ownWid.replace("@c.us", "") : null,
    rawType: body?.messageData?.typeMessage, rawMessage: body?.messageData,
  });
  return ok();
}
