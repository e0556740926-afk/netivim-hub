import { NextRequest, NextResponse } from "next/server";

/**
 * "Add to calendar" for ועידת נתיבים — the link behind the calendar button sent
 * after a WhatsApp RSVP. Public, no personal data. Apple devices get an .ics
 * (opens straight in the Calendar app); everyone else goes to Google Calendar.
 */
export const dynamic = "force-dynamic";

const TITLE = "ועידת נתיבים תשפ״ז";
const LOCATION = "אולם צהלה, משה סנה 199, רמת השרון";
const DETAILS = "קבלת פנים 18:45 · ערבית 19:15 · פתיחה 19:30\nההשתתפות בהזמנה אישית ובאישור הגעה מראש.\nhttps://netivimportal.org";
// 29.12.2026, 18:45–22:30 Israel time (UTC+2).
const START = "20261229T164500Z";
const END = "20261229T203000Z";

function ics(): string {
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
  return [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Netivim//Veida//HE", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "BEGIN:VEVENT", "UID:veida-5787@netivimportal.org", "DTSTAMP:20261212T000000Z",
    `DTSTART:${START}`, `DTEND:${END}`, `SUMMARY:${esc(TITLE)}`, `LOCATION:${esc(LOCATION)}`, `DESCRIPTION:${esc(DETAILS)}`,
    "BEGIN:VALARM", "TRIGGER:-P1D", "ACTION:DISPLAY", `DESCRIPTION:${esc("מחר: " + TITLE)}`, "END:VALARM",
    "END:VEVENT", "END:VCALENDAR", "",
  ].join("\r\n");
}

export function GET(req: NextRequest) {
  const ua = req.headers.get("user-agent") || "";
  const wantIcs = req.nextUrl.searchParams.get("f") === "ics" || /iPhone|iPad|iPod|Macintosh/i.test(ua);
  if (wantIcs) {
    return new NextResponse(ics(), { headers: { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": 'inline; filename="veida.ics"', "Cache-Control": "public, max-age=300" } });
  }
  const g = new URL("https://calendar.google.com/calendar/render");
  g.searchParams.set("action", "TEMPLATE");
  g.searchParams.set("text", TITLE);
  g.searchParams.set("dates", `${START}/${END}`);
  g.searchParams.set("location", LOCATION);
  g.searchParams.set("details", DETAILS);
  g.searchParams.set("ctz", "Asia/Jerusalem");
  return NextResponse.redirect(g.toString(), 302);
}
