// Everything that happens to an incoming private WhatsApp message once the
// transport (Green API or the official Cloud API) has been unwrapped:
// dedupe, open invitations, staff bot, opt-out, event bot, leads.
import sql from "@/lib/db";
import { normalizePhoneKey, sendWhatsApp } from "@/lib/whatsapp";
import { handleMessage } from "@/lib/whatsapp-bot/bot";
import { findUserByPhone, makeBotDeps } from "@/lib/whatsapp-bot/bot-db";
import { maskIdsInText } from "@/lib/whatsapp-bot/parse";
import { sendBotReply } from "@/lib/whatsapp-bot/send";
import { getBotSettings, supportPhone } from "@/lib/whatsapp-bot/settings";
import { renderAsText } from "@/lib/whatsapp-bot/render";
import { EVENT_BOT_SENDER, findEventGuest, handleEventMessage } from "@/lib/whatsapp-bot/event-bot";
import { stopPhone } from "@/lib/privacy";
import { handleVeidaConfirm, handleOutreachReply, handleJoinLink, handleVeidaJoin } from "@/lib/whatsapp-bot/outreach";
import { isJoinLinkText, isVeidaJoinText } from "@/lib/whatsapp-bot/outreach-parse";
import { handlePartnerTurn } from "@/lib/whatsapp-bot/partner-bot";
import { approvePartner, decideReferral, findPartnerByPhone, makePartnerDeps, partnerFlowActive, partnerTablesReady, sendPartnerReply } from "@/lib/whatsapp-bot/partner-db";
import { isPartnerJoinText, partnerApproval, partnerCommand, PARTNER_SENDER, referralDecision } from "@/lib/whatsapp-bot/partner-parse";

/** "הסר" / "stop" — an opt-out, from anyone who isn't staff, handled before anything else. */
const STOP_RE = /^\s*(הסר|הסירו|הסרה|להסיר|הסר אותי|הסרה מרשימת התפוצה|stop|unsubscribe)\s*[.!]?\s*$/i;
const STOP_REPLY = "הוסרת ✓ לא נשלח לך עוד הודעות.\nאם התכוונת לבטל את ההרשמה לאירוע, כתוב *ביטול*.";
const RATE_LIMIT_PER_MIN = 30;

export type IncomingInput = { text: string; buttonId: string | null; stanzaId: string | null; kind: "text" | "button" } | null;

export async function logMessage(phone: string, dir: "in" | "out", body: string, waId: string | null, sender: string, status: string, kind = "text", meta: any = null) {
  try {
    await sql`INSERT INTO whatsapp_messages (phone, case_id, direction, body, wa_message_id, sender_name, status, kind, meta)
      VALUES (${phone}, ${null}, ${dir}, ${maskIdsInText(body).slice(0, 2000)}, ${waId}, ${sender}, ${status}, ${kind}, ${meta ? JSON.stringify(meta) : null}::jsonb)`;
  } catch {
    // kind/meta columns not there yet — log without them
    await sql`INSERT INTO whatsapp_messages (phone, case_id, direction, body, wa_message_id, sender_name, status)
      VALUES (${phone}, ${null}, ${dir}, ${maskIdsInText(body).slice(0, 2000)}, ${waId}, ${sender}, ${status})`.catch(() => {});
  }
}

/** A tap or word that belongs to the partners bot (its buttons, list rows or template quick reply). */
const isPartnerButton = (id: string | null | undefined) => /^(p_|track:)/.test(String(id || ""));

/**
 * The "שותפי נתיבים" bot for this message. Returns true when it answered
 * (false = not a partner message → the other handlers go on).
 */
async function runPartnerBot(phoneKey: string, input: NonNullable<IncomingInput>, senderName: string | null, waMessageId: string | null | undefined, joinText: boolean): Promise<boolean> {
  try {
    if (process.env.WHATSAPP_BOT_ENABLED !== "true" || !(await partnerTablesReady())) return false;
    const settings = await getBotSettings();
    if (!settings.enabled) return false;
    const replies = await handlePartnerTurn(makePartnerDeps(phoneKey), { phoneKey, senderName, joinText }, { text: input.text || "", buttonId: input.buttonId });
    if (!replies) return false;
    await logMessage(phoneKey, "in", input.text || `[${input.buttonId}]`, waMessageId || null, senderName || "שותף", "bot", input.kind,
      input.buttonId ? { buttonId: input.buttonId, partner: true } : { partner: true });
    const [rate] = await sql`SELECT count(*)::int AS n FROM whatsapp_messages WHERE phone = ${phoneKey} AND direction = 'in' AND created_at > now() - interval '1 minute'`;
    if (Number(rate?.n) > 20) return true;
    for (const r of replies) {
      const sent = await sendPartnerReply(phoneKey, r);
      const shown = r.list ? `${r.text}\n[רשימה: ${r.list.rows.map(x => x.title).join(" | ")}]` : r.buttons?.length ? `${r.text}\n[${r.buttons.map(b => b.label).join(" | ")}]` : r.text;
      await logMessage(phoneKey, "out", shown, sent.id || null, PARTNER_SENDER, sent.ok ? "sent" : "failed", r.list || r.buttons?.length ? "button" : "text", { partner: true });
    }
    return true;
  } catch (e) {
    console.error("[wa-webhook] partner bot", e instanceof Error ? e.message : e);
    return false;
  }
}

export async function processIncoming(p: {
  phoneKey: string; input: IncomingInput; waMessageId: string | null | undefined; senderName: string | null;
  ownPhone: string | null; rawType?: string; rawMessage?: any;
}): Promise<void> {
  const { phoneKey, waMessageId, senderName, ownPhone, rawType, rawMessage } = p;
  // The invitation template's "remove me" quick reply = typing הסר.
  const input = p.input?.buttonId === "outreach_stop" ? { ...p.input, text: "הסר", buttonId: null } : p.input;
  try {
    if (waMessageId) {
      const seen = await sql`SELECT 1 FROM whatsapp_messages WHERE wa_message_id = ${waMessageId} LIMIT 1`;
      if (seen.length) return;
    }

    const user = await findUserByPhone(phoneKey);

    // A coordinator / manager answering a partner's referral (button, template quick reply, or "אשר 12").
    if (user && input && (input.text || input.buttonId)) {
      const a = partnerApproval(input.text, input.buttonId);
      if (a) {
        await logMessage(phoneKey, "in", input.text || `[${input.buttonId}]`, waMessageId || null, user.name, "bot", input.kind, { partnerId: a.id });
        const text = await approvePartner(user, a.id);
        const r = await sendWhatsApp(phoneKey, text);
        await logMessage(phoneKey, "out", text, (r as any).id || null, PARTNER_SENDER, r.ok ? "sent" : "failed");
        return;
      }
      const d = referralDecision(input.text, input.buttonId);
      if (d) {
        await logMessage(phoneKey, "in", input.text || `[${input.buttonId}]`, waMessageId || null, user.name, "bot", input.kind, { referralId: d.id });
        const text = await decideReferral(user, d.id, d.ok);
        const r = await sendWhatsApp(phoneKey, text);
        await logMessage(phoneKey, "out", text, (r as any).id || null, PARTNER_SENDER, r.ok ? "sent" : "failed");
        return;
      }
    }

    // שותפי נתיבים: the join link, a partner's tap, an open partner conversation, or a partner's explicit command —
    // before the invitation handlers, which would otherwise take free text from anyone with an open invitation.
    if (input && (input.text || input.buttonId) && !(input.text && STOP_RE.test(input.text))) {
      const joinText = !input.buttonId && isPartnerJoinText(input.text);
      let mine = joinText || isPartnerButton(input.buttonId) || (await partnerFlowActive(phoneKey));
      if (!mine && !user && input.text && partnerCommand(input.text)) mine = !!(await findPartnerByPhone(phoneKey));
      if (mine && (await runPartnerBot(phoneKey, input, senderName || null, waMessageId, joinText))) return;
    }

    // The conference bot link (sent from the invitee board): recognised by phone, asked alone / with companion.
    if (input?.text && !input.buttonId && isVeidaJoinText(input.text)) {
      const handled = await handleVeidaJoin({
        phoneKey, text: input.text, senderName: senderName || null,
        log: (dir, text, sender, kind = "text", meta = null) => logMessage(phoneKey, dir, text, dir === "in" ? waMessageId || null : null, sender, "bot", kind, meta),
      }).catch(e => { console.error("[wa-webhook] veida join", e instanceof Error ? e.message : e); return false; });
      if (handled) return;
    }

    // The public join link (prefilled text) for the academy exposure day: register / more details.
    if (input?.text && !input.buttonId && isJoinLinkText(input.text)) {
      const handled = await handleJoinLink({
        phoneKey, text: input.text, isStaff: !!user, senderName: senderName || null,
        log: (dir, text, sender, kind = "text", meta = null) => logMessage(phoneKey, dir, text, dir === "in" ? waMessageId || null : null, sender, "bot", kind, meta),
      }).catch(e => { console.error("[wa-webhook] join link", e instanceof Error ? e.message : e); return false; });
      if (handled) return;
    }

    // A personal event invitation is open for this phone (event_outreach):
    // its yes / no / questions are handled first — staff only for yes/no, so
    // testing it doesn't hijack their regular bot. "הסר" still goes below.
    if (input && (input.text || input.buttonId) && !(input.text && STOP_RE.test(input.text))) {
      const reply = {
        phoneKey, text: input.text || "", buttonId: input.buttonId, isStaff: !!user,
        senderName: senderName || null,
        supportPhone: async () => supportPhone(await getBotSettings()),
        log: (dir, text, sender, kind = "text", meta = null) => logMessage(phoneKey, dir, text, dir === "in" ? waMessageId || null : null, sender, "bot", kind, meta),
      } satisfies Parameters<typeof handleOutreachReply>[0];
      const handled = (await handleVeidaConfirm(reply).catch(e => { console.error("[wa-webhook] veida confirm", e instanceof Error ? e.message : e); return false; }))
        || (await handleOutreachReply(reply).catch(e => { console.error("[wa-webhook] outreach", e instanceof Error ? e.message : e); return false; }));
      if (handled) return;
    }

    if (user) {
      if (!input || (!input.text && !input.buttonId)) {
        // An unknown message type from staff (sticker, voice, a new button shape) —
        // keep the raw shape for debugging, then point them at text.
        await logMessage(phoneKey, "in", `[${rawType || "unknown"}]`, waMessageId || null, user.name, "bot", "other", { messageData: rawMessage });
        const settings0 = await getBotSettings();
        // Voice notes / photos / stickers: one short note per 30 minutes at most, never one per message.
        if (process.env.WHATSAPP_BOT_ENABLED === "true" && settings0.enabled && !["reactionMessage", "stickerMessage", "reaction", "sticker"].includes(rawType || "")) {
          const [recent] = await sql`SELECT 1 AS x FROM whatsapp_messages WHERE phone = ${phoneKey} AND direction = 'out'
            AND (body LIKE 'אני מבין רק טקסט%' OR body LIKE 'לא הבנתי%') AND created_at > now() - interval '30 minutes' LIMIT 1`;
          if (!recent) {
            const note = "אני מבין רק טקסט וכפתורים 🙂 כתבו *תפריט* כדי להתחיל.";
            const r = await sendWhatsApp(phoneKey, note);
            await logMessage(phoneKey, "out", note, (r as any).id || null, "בוט", r.ok ? "sent" : "failed");
          }
        }
        return;
      }

      await logMessage(phoneKey, "in", input.text || `[${input.buttonId}]`, waMessageId || null, user.name, "bot", input.kind,
        input.kind === "button" ? { buttonId: input.buttonId, stanzaId: input.stanzaId } : null);

      const settings = await getBotSettings();
      if (process.env.WHATSAPP_BOT_ENABLED !== "true" || !settings.enabled) return;
      const [hasSessions] = await sql`SELECT to_regclass('whatsapp_sessions') IS NOT NULL AS ok`;
      if (!hasSessions?.ok) return;

      const [rate] = await sql`SELECT count(*)::int AS n FROM whatsapp_messages WHERE phone = ${phoneKey} AND direction = 'in' AND created_at > now() - interval '1 minute'`;
      if (Number(rate?.n) > RATE_LIMIT_PER_MIN) { console.warn("[wa-bot] rate limited", phoneKey); return; }

      const deps = makeBotDeps({ userPhone: phoneKey, instancePhone: ownPhone });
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
      return;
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
      return;
    }

    // Not staff: someone registered / personally invited to an upcoming event
    // gets the event bot (event details, their registration, tracks questions).
    if (input?.text && process.env.WHATSAPP_BOT_ENABLED === "true") {
      const guest = await findEventGuest(phoneKey);
      if (guest) {
        await logMessage(phoneKey, "in", input.text, waMessageId || null, guest.name || senderName || "משתתף", "bot", "text", { eventId: guest.eventId });
        const settings = await getBotSettings();
        if (!settings.enabled) return;
        const [rate] = await sql`SELECT count(*)::int AS n FROM whatsapp_messages WHERE phone = ${phoneKey} AND direction = 'in' AND created_at > now() - interval '1 minute'`;
        if (Number(rate?.n) > 10) return;
        let replies;
        try { replies = await handleEventMessage(guest, phoneKey, input.text, () => supportPhone(settings)); }
        catch (e) { console.error("[wa-bot] event handler failed", e); replies = [{ text: "משהו השתבש אצלי 😕 נסו שוב בעוד רגע." }]; }
        for (const r of replies) {
          const sent = await sendWhatsApp(phoneKey, renderAsText(r));
          await logMessage(phoneKey, "out", r.text, (sent as any).id || null, EVENT_BOT_SENDER, sent.ok ? "sent" : "failed", (r as any).ai ? "ai" : "text");
        }
        return;
      }
    }

    // Not staff: a partner (contact of type partner) gets the partners bot.
    if (input && (input.text || input.buttonId) && (await findPartnerByPhone(phoneKey))) {
      if (await runPartnerBot(phoneKey, input, senderName || null, waMessageId, false)) return;
    }

    // Not staff: keep the existing behaviour for leads only.
    if (!input?.text) return;
    const leads = await sql`SELECT id, phone FROM leads WHERE deleted_at IS NULL AND COALESCE(phone,'') <> ''`;
    const match = (leads as any[]).find(l => normalizePhoneKey(l.phone) === phoneKey);
    if (match) {
      await sql`INSERT INTO whatsapp_messages (phone, case_id, direction, body, wa_message_id, sender_name, status)
        VALUES (${phoneKey}, ${match.id}, 'in', ${input.text.slice(0, 2000)}, ${waMessageId || null}, ${senderName || null}, 'received')`;
    }
  } catch (e) {
    console.error("[wa-webhook]", e);
  }
}
