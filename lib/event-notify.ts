// WhatsApp messages around event registration. Best-effort and no-throw:
// a failed notification never fails the registration that triggered it.
// These are service messages about the event the person registered to —
// no marketing consent needed — but a number that answered "הסר" gets
// nothing, and every send is logged once per kind in event_messages.
import sql from '@/lib/db'
import {logAudit} from '@/lib/audit'
import {sendWhatsApp,greenApi,toChatId} from '@/lib/whatsapp'
import {cloudEnabled} from '@/lib/wa-cloud'
import {sendTemplate} from '@/lib/wa-transport'
import {regNo,whenLine} from '@/lib/veida'
import {isSuppressed} from '@/lib/privacy'
import {waPrivacyFooter} from '@/lib/privacy-texts'

type Ev={id:number|string;name:string;date?:unknown;time?:string|null;location?:string|null;page_design?:string|null}
const ORIGIN=()=>(process.env.NEXTAUTH_URL||'https://netivimportal.org').replace(/\/$/,'')
const BANNER_URL=()=>`${ORIGIN()}/veida/registration-banner.jpg`
const first=(name:string)=>name.trim().split(/\s+/)[0]||''

async function logSend(kind:string,attendeeId:number,ok:boolean){
 await logAudit({entityType:'event_attendee',entityId:attendeeId,action:'event.'+kind,actorName:'מערכת',summary:ok?'נשלח בוואטסאפ':'שליחה בוואטסאפ נכשלה'} as any)
}
/** One row per attempt; a successful one per (attendee, kind) at most. */
async function recordMessage(attendeeId:number,eventId:number|string,kind:string,template:string,ok:boolean,error=''){
 try{await sql`INSERT INTO event_messages(attendee_id,event_id,kind,template,ok,error) VALUES(${attendeeId},${eventId},${kind},${template},${ok},${error.slice(0,300)}) ON CONFLICT DO NOTHING`}catch{}
}
export async function alreadySent(attendeeId:number,kind:string){
 try{const [r]=await sql`SELECT 1 AS x FROM event_messages WHERE attendee_id=${attendeeId} AND kind=${kind} AND ok LIMIT 1`;return !!r}catch{return false}
}

/** The confirmation text, shared by the live send, the one-off catch-up send and its preview. */
export function confirmationText(p:{event:Ev;attendeeId:number;name:string;guest:string|null;waitlisted?:boolean}){
 const lines=[p.waitlisted?`שלום ${first(p.name)}, בקשת ההרשמה שלך ל${p.event.name} התקבלה ונמצאת ברשימת ההמתנה. נעדכן אותך כאן אם יתפנה מקום.`:`שלום ${first(p.name)}, ההרשמה שלך ל${p.event.name} התקבלה ✓`,whenLine(p.event),`מספר הרשמה: ${regNo(p.attendeeId)}`]
 if(p.guest)lines.push(`בקשת המלווה (${p.guest}) ממתינה לאישור – נעדכן אותך כאן.`)
 lines.push('לפני האירוע נשלח לך כאן תזכורת ופרטי הגעה.','יש שאלה? אפשר לכתוב לנו כאן.','',waPrivacyFooter(ORIGIN()))
 return lines.filter(l=>l!==null&&l!==undefined&&l!==false as any).join('\n').replace(/\n{3,}/g,'\n\n')
}

/**
 * Registration confirmation for every event. The conference keeps its banner
 * (image with the text as caption); other events get the text alone.
 * Returns true when WhatsApp accepted the message.
 */
export async function sendRegistrationConfirmation(p:{event:Ev;attendeeId:number;name:string;phone:string;guest:string|null;waitlisted?:boolean;template?:string}):Promise<boolean>{
 try{
  if(await alreadySent(p.attendeeId,'confirmation'))return true
  if(await isSuppressed(p.phone)){await recordMessage(p.attendeeId,p.event.id,'confirmation',p.template||'confirmation-v1',false,'הנמען ביקש הסרה');return false}
  const text=confirmationText(p)
  const chatId=toChatId(p.phone)
  let ok=false,err=''
  // Official number, conference: one uniform message for everyone — the approved
  // template with the banner. A companion request follows as a short text.
  if(cloudEnabled()&&p.event.page_design==='veida'&&!p.waitlisted){
   const t=await sendTemplate(p.phone,'veida_registration_confirm',{headerImage:BANNER_URL(),params:[first(p.name)||'שלום',String(p.event.name),whenLine(p.event)||'—',regNo(p.attendeeId)]})
   ok=t.ok;if(!ok)err=String(t.error||'').slice(0,200)
   if(ok&&p.guest)await sendWhatsApp(p.phone,`בקשת המלווה (${p.guest}) ממתינה לאישור – נעדכן אותך כאן.`).catch(()=>null)
  }
  if(!ok&&p.event.page_design==='veida'&&chatId){
   const img=await greenApi('sendFileByUrl',{chatId,urlFile:BANNER_URL(),fileName:'veida.jpg',caption:text},20000).catch(()=>null)
   ok=!!(img?.ok&&img.data?.idMessage)
  }
  if(!ok){const r=await sendWhatsApp(p.phone,text);ok=!!r.ok;if(!ok)err=String((r as any).reason||'').slice(0,200)}
  await recordMessage(p.attendeeId,p.event.id,'confirmation',p.template||'confirmation-v1',ok,err)
  await logSend('confirmation',p.attendeeId,ok)
  return ok
 }catch(e){console.error('[event-notify] confirmation',e instanceof Error?e.name:'error');return false}
}

/** Tells the registrant whether their companion was approved or not. */
export async function sendCompanionDecision(companionId:number,approved:boolean){
 try{
  const [row]=await sql`SELECT g.name AS guest,h.id AS host_id,h.name AS host,h.phone,e.id AS event_id,e.name AS event,e.date,e.time,e.location
   FROM event_attendees g JOIN event_attendees h ON h.id=g.companion_of JOIN events e ON e.id=g.event_id WHERE g.id=${companionId} LIMIT 1`
  if(!row?.phone||await isSuppressed(row.phone))return
  const text=approved
   ?`שלום ${first(row.host)}, המלווה שלך (${row.guest}) אושר/ה ל${row.event} ✓\n${whenLine(row)}\nנשמח לראות את שניכם.`
   :`שלום ${first(row.host)}, לצערנו לא נוכל לאשר את הגעת המלווה (${row.guest}) ל${row.event}, בשל מגבלת מקום.\nההרשמה שלך בתוקף ונשמח מאוד לראותך.`
  const r=await sendWhatsApp(row.phone,text)
  await recordMessage(Number(row.host_id),row.event_id,approved?'companion_approved':'companion_declined','companion-v1',!!r.ok)
  await logSend(approved?'companion_approved':'companion_declined',Number(row.host_id),!!r.ok)
 }catch(e){console.error('[event-notify] companion',e instanceof Error?e.name:'error')}
}

/**
 * Conference (page_design = veida) only: tells the system's active admins on
 * WhatsApp that someone new registered. Name, running count and a link to the
 * event in the system — no phone and no form answers on private phones.
 */
export async function notifyManagersOfRegistration(p:{event:Ev;attendeeId:number;answers:Record<string,unknown>;guest:string|null}){
 try{
  const admins=await sql`SELECT name,phone FROM users WHERE role='admin' AND status='active' AND COALESCE(phone,'')<>''`
  if(!admins.length)return
  const [info]=await sql`SELECT (SELECT count(*)::int FROM event_attendees WHERE event_id=${p.event.id} AND companion_of IS NULL AND declined_at IS NULL) AS total`
  const text=[
   `📝 *נרשמ/ה חדש/ה ל${p.event.name}*`,
   `👤 ${String(p.answers.name??'').trim()}${p.guest?' (+ בקשת מלווה)':''}`,
   `סה״כ נרשמים: ${info?.total??'—'}`,
   `לפרטים במערכת: ${ORIGIN()}/admin/events?manage=${p.event.id}`,
  ].join('\n')
  for(const m of admins as any[])await sendWhatsApp(m.phone,text).catch(()=>null)
 }catch(e){console.error('[event-notify] managers',e instanceof Error?e.name:'error')}
}
