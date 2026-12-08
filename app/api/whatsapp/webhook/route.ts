import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import sql from "@/lib/db";
import { normalizePhoneKey, sendWhatsApp } from "@/lib/whatsapp";
import { handleMessage } from "@/lib/whatsapp-bot/bot";
import { findUserByPhone, makeBotDeps } from "@/lib/whatsapp-bot/bot-db";
import { maskIdsInText } from "@/lib/whatsapp-bot/parse";
import { sendBotReply } from "@/lib/whatsapp-bot/send";
import { getBotSettings, supportPhone } from "@/lib/whatsapp-bot/settings";
import { renderAsText } from "@/lib/whatsapp-bot/render";
import { extractInput } from "@/lib/whatsapp-bot/extract";
import { EVENT_BOT_SENDER, findEventGuest, handleEventMessage } from "@/lib/whatsapp-bot/event-bot";
import { stopPhone } from "@/lib/privacy";
import { handleOutreachReply } from "@/lib/whatsapp-bot/outreach";

/** "הסר" / "stop" — an opt-out, from anyone who isn't staff, handled before anything else. */
const STOP_RE = /^\s*(הסר|הסירו|הסרה|להסיר|הסר אותי|stop|unsubscribe)\s*[.!]?\s*$/i;
const STOP_REPLY = "הוסרת ✓ לא נשלח לך עוד הודעות.\nאם התכוונת לבטל את ההרשמה לאירוע, כתוב *ביטול*.";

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
const RATE_LIMIT_PER_MIN = 30;

function authorized(req: NextRequest): boolean {
  const expected = process.env.WHATSAPP_WEBHOOK_TOKEN;
  if (!expected) return false;
  const header = req.headers.get("authorization") || "";
  const given = header.replace(/^Bearer\s+/i, "") || req.nextUrl.searchParams.get("token") || "";
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function logMessage(phone: string, dir: "in" | "out", body: string, waId: string | null, sender: string, status: string, kind = "text", meta: any = null) {
  try {
    await sql`INSERT INTO whatsapp_messages (phone, case_id, direction, body, wa_message_id, sender_name, status, kind, meta)
      VALUES (${phone}, ${null}, ${dir}, ${maskIdsInText(body).slice(0, 2000)}, ${waId}, ${sender}, ${status}, ${kind}, ${meta ? JSON.stringify(meta) : null}::jsonb)`;
  } catch {
    // kind/meta columns not there yet — log without them
    await sql`INSERT INTO whatsapp_messages (phone, case_id, direction, body, wa_message_id, sender_name, status)
      VALUES (${phone}, ${null}, ${dir}, ${maskIdsInText(body).slice(0, 2000)}, ${waId}, ${sender}, ${status})`.catch(() => {});
  }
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

  try {
    if (waMessageId) {
      const seen = await sql`SELECT 1 FROM whatsapp_messages WHERE wa_message_id = ${waMessageId} LIMIT 1`;
      if (seen.length) return ok();
    }

    const user = await findUserByPhone(phoneKey);

    // A personal event invitation is open for this phone (event_outreach):
    // its yes / no / questions are handled first — staff only for yes/no, so
    // testing it doesn't hijack their regular bot. "הסר" still goes below.
    if (input && (input.text || input.buttonId) && !(input.text && STOP_RE.test(input.text))) {
      const handled = await handleOutreachReply({
        phoneKey, text: input.text || "", buttonId: input.buttonId, isStaff: !!user,
        senderName: body?.senderData?.senderName || null,
        supportPhone: async () => supportPhone(await getBotSettings()),
        log: (dir, text, sender, kind = "text", meta = null) => logMessage(phoneKey, dir, text, dir === "in" ? waMessageId || null : null, sender, "bot", kind, meta),
      }).catch(e => { console.error("[wa-webhook] outreach", e instanceof Error ? e.message : e); return false; });
      if (handled) return ok();
    }

    if (user) {
      if (!input || (!input.text && !input.buttonId)) {
        // An unknown message type from staff (sticker, voice, a new button shape) —
        // keep the raw shape for debugging, then point them at text.
        await logMessage(phoneKey, "in", `[${body?.messageData?.typeMessage || "unknown"}]`, waMessageId || null, user.name, "bot", "other", { messageData: body?.messageData });
        const settings0 = await getBotSettings();
        // Voice notes / photos / stickers: one short note per 30 minutes at most, never one per message.
        if (process.env.WHATSAPP_BOT_ENABLED === "true" && settings0.enabled && !["reactionMessage", "stickerMessage"].includes(body?.messageData?.typeMessage)) {
          const [recent] = await sql`SELECT 1 AS x FROM whatsapp_messages WHERE phone = ${phoneKey} AND direction = 'out'
            AND (body LIKE 'אני מבין רק טקסט%' OR body LIKE 'לא הבנתי%') AND created_at > now() - interval '30 minutes' LIMIT 1`;
          if (!recent) {
            const note = "אני מבין רק טקסט וכפתורים 🙂 כתבו *תפריט* כדי להתחיל.";
            const r = await sendWhatsApp(phoneKey, note);
            await logMessage(phoneKey, "out", note, (r as any).id || null, "בוט", r.ok ? "sent" : "failed");
          }
        }
        return ok();
      }

      await logMessage(phoneKey, "in", input.text || `[${input.buttonId}]`, waMessageId || null, user.name, "bot", input.kind,
        input.kind === "button" ? { buttonId: input.buttonId, stanzaId: input.stanzaId } : null);

      const settings = await getBotSettings();
      if (process.env.WHATSAPP_BOT_ENABLED !== "true" || !settings.enabled) return ok();
      const [hasSessions] = await sql`SELECT to_regclass('whatsapp_sessions') IS NOT NULL AS ok`;
      if (!hasSessions?.ok) return ok();

      const [rate] = await sql`SELECT count(*)::int AS n FROM whatsapp_messages WHERE phone = ${phoneKey} AND direction = 'in' AND created_at > now() - interval '1 minute'`;
      if (Number(rate?.n) > RATE_LIMIT_PER_MIN) { console.warn("[wa-bot] rate limited", phoneKey); return ok(); }

      const deps = makeBotDeps({ userPhone: phoneKey, instancePhone: ownWid ? ownWid.replace("@c.us", "") : null });
      let replies;
      try {
        replies = await handleMessage(deps, user, phoneKey, input);
      } catch (e) {
        const ref = Math.random().toString(36).slice(2, 8);
        console.error(`[wa-bot] handler failed ref=${ref}`, e);
        replies = [{ text: `משהו השתבש אצלי 😕 הטיוטה שמורה — נסו שוב בעוד רגע.\n_קוד תקלה: ${ref}_` }];
      }
      for (const r of replies) {
        const sent = await sendBotReply(phoneKey, r, settings);
        await logMessage(phoneKey, "out", sent.mode === "buttons" ? r.text + (r.buttons?.length ? `\n[${r.buttons.map(b => b.label).join(" | ")}]` : "") : renderAsText(r),
          sent.id || null, "בוט", sent.ok ? "sent" : "failed", sent.mode === "buttons" ? "button" : "text", sent.error ? { error: String(sent.error).slice(0, 300) } : null);
        if (sent.disabledButtons) {
          const to = await supportPhone(settings);
          if (to) await sendWhatsApp(to, "⚠️ *בוט נתיבים:* כפתורי הוואטסאפ נכשלו 3 פעמים ברצף וכובו אוטומטית. הבוט ממשיך לעבוד עם טקסט ממוספר. אפשר להדליק אותם שוב במסך ההגדרות.");
        }
      }
      return ok();
    }

    // Not staff: "הסר" blocks every further message to this number (campaigns,
    // event confirmations and reminders) — works even when the bot is off.
    if (input?.text && STOP_RE.test(input.text)) {
      await stopPhone(phoneKey, "וואטסאפ: הנמען השיב הסר").catch(e => console.error("[wa-webhook] stop", e));
      await sql`UPDATE event_outreach SET status = 'declined', replied_at = now(), updated_at = now()
        WHERE phone_tail = ${phoneKey.slice(-9)} AND status IN ('pending', 'queued', 'sent')`.catch(() => {});
      const guest = await findEventGuest(phoneKey).catch(() => null);
      if (guest) await logMessage(phoneKey, "in", input.text, waMessageId || null, guest.name || "משתתף", "bot", "text", { eventId: guest.eventId, stop: true });
      const r = await sendWhatsApp(phoneKey, STOP_REPLY);
      if (guest) await logMessage(phoneKey, "out", STOP_REPLY, (r as any).id || null, EVENT_BOT_SENDER, r.ok ? "sent" : "failed");
      return ok();
    }

    // Not staff: someone registered / personally invited to an upcoming event
    // gets the event bot (event details, their registration, tracks questions).
    if (input?.text && process.env.WHATSAPP_BOT_ENABLED === "true") {
      const guest = await findEventGuest(phoneKey);
      if (guest) {
        await logMessage(phoneKey, "in", input.text, waMessageId || null, guest.name || body?.senderData?.senderName || "משתתף", "bot", "text", { eventId: guest.eventId });
        const settings = await getBotSettings();
        if (!settings.enabled) return ok();
        const [rate] = await sql`SELECT count(*)::int AS n FROM whatsapp_messages WHERE phone = ${phoneKey} AND direction = 'in' AND created_at > now() - interval '1 minute'`;
        if (Number(rate?.n) > 10) return ok();
        let replies;
        try { replies = await handleEventMessage(guest, phoneKey, input.text, () => supportPhone(settings)); }
        catch (e) { console.error("[wa-bot] event handler failed", e); replies = [{ text: "משהו השתבש אצלי 😕 נסו שוב בעוד רגע." }]; }
        for (const r of replies) {
          const sent = await sendWhatsApp(phoneKey, renderAsText(r));
          await logMessage(phoneKey, "out", r.text, (sent as any).id || null, EVENT_BOT_SENDER, sent.ok ? "sent" : "failed", (r as any).ai ? "ai" : "text");
        }
        return ok();
      }
    }

    // Not staff: keep the existing behaviour for leads only.
    if (!input?.text) return ok();
    const leads = await sql`SELECT id, phone FROM leads WHERE deleted_at IS NULL AND COALESCE(phone,'') <> ''`;
    const match = (leads as any[]).find(l => normalizePhoneKey(l.phone) === phoneKey);
    if (match) {
      await sql`INSERT INTO whatsapp_messages (phone, case_id, direction, body, wa_message_id, sender_name, status)
        VALUES (${phoneKey}, ${match.id}, 'in', ${input.text.slice(0, 2000)}, ${waMessageId || null}, ${body?.senderData?.senderName || null}, 'received')`;
    }
  } catch (e) {
    console.error("[wa-webhook]", e);
  }
  return ok();
}
