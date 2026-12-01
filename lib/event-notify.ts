// WhatsApp messages around event registration. Best-effort and no-throw:
// a failed notification never fails the registration that triggered it.
import sql from '@/lib/db'
import {logAudit} from '@/lib/audit'
import {sendWhatsApp,greenApi,toChatId} from '@/lib/whatsapp'
import {regNo,whenLine} from '@/lib/veida'

type Ev={id:number|string;name:string;date?:unknown;time?:string|null;location?:string|null}
const first=(name:string)=>name.trim().split(/\s+/)[0]||''

async function logSend(kind:string,attendeeId:number,ok:boolean){
 await logAudit({entityType:'event_attendee',entityId:attendeeId,action:'event.'+kind,actorName:'מערכת',summary:ok?'נשלח בוואטסאפ':'שליחה בוואטסאפ נכשלה'} as any)
}

export async function sendRegistrationConfirmation(p:{event:Ev;attendeeId:number;name:string;phone:string;guest:string|null}){
 try{
  const lines=[`שלום ${first(p.name)}, ההרשמה שלך ל${p.event.name} התקבלה ✓`,whenLine(p.event),`מספר הרשמה: ${regNo(p.attendeeId)}`]
  if(p.guest)lines.push(`בקשת המלווה (${p.guest}) ממתינה לאישור – נעדכן אותך כאן.`)
  lines.push('יום לפני האירוע נשלח לך פרטי הגעה וחניה.','יש שאלה על האירוע או על המסלולים? אפשר לכתוב לנו כאן.')
  const r=await sendWhatsApp(p.phone,lines.filter(Boolean).join('\n'))
  await logSend('confirmation',p.attendeeId,!!r.ok)
 }catch(e){console.error('[event-notify] confirmation',e instanceof Error?e.name:'error')}
}

/** Tells the registrant whether their companion was approved or not. */
export async function sendCompanionDecision(companionId:number,approved:boolean){
 try{
  const [row]=await sql`SELECT g.name AS guest,h.id AS host_id,h.name AS host,h.phone,e.name AS event,e.date,e.time,e.location
   FROM event_attendees g JOIN event_attendees h ON h.id=g.companion_of JOIN events e ON e.id=g.event_id WHERE g.id=${companionId} LIMIT 1`
  if(!row?.phone)return
  const text=approved
   ?`שלום ${first(row.host)}, המלווה שלך (${row.guest}) אושר/ה ל${row.event} ✓\n${whenLine(row)}\nנשמח לראות את שניכם.`
   :`שלום ${first(row.host)}, לצערנו לא נוכל לאשר את הגעת המלווה (${row.guest}) ל${row.event}, בשל מגבלת מקום.\nההרשמה שלך בתוקף ונשמח מאוד לראותך.`
  const r=await sendWhatsApp(row.phone,text)
  await logSend(approved?'companion_approved':'companion_declined',Number(row.host_id),!!r.ok)
 }catch(e){console.error('[event-notify] companion',e instanceof Error?e.name:'error')}
}

/**
 * Conference (page_design = veida) only: tells the system's active admins on
 * WhatsApp that someone new registered — the conference banner with the details
 * and the running count as its caption, in a single message.
 * Best-effort like everything here — never blocks the registration.
 */
export async function notifyManagersOfRegistration(p:{event:Ev;attendeeId:number;answers:Record<string,unknown>;guest:string|null}){
 try{
  const admins=await sql`SELECT name,phone FROM users WHERE role='admin' AND status='active' AND COALESCE(phone,'')<>''`
  if(!admins.length)return
  const [info]=await sql`SELECT
    (SELECT count(*)::int FROM event_attendees WHERE event_id=${p.event.id} AND companion_of IS NULL AND declined_at IS NULL) AS total,
    (SELECT u.name FROM event_attendees a JOIN users u ON u.id=a.inviter_id WHERE a.id=${p.attendeeId}) AS inviter`
  const a=p.answers,val=(k:string)=>String(a[k]??'').trim()
  const lines=[
   `📝 *נרשמ/ה חדש/ה ל${p.event.name}*`,
   '',
   `👤 ${val('name')}`,
   val('phone')&&`📱 ${val('phone')}`,
   val('city')&&`📍 ${val('city')}`,
   val('role_org')&&`💼 ${val('role_org')}`,
   p.guest&&`👥 מלווה: ${p.guest} (ממתין לאישור)`,
   info?.inviter&&`✉️ הוזמן/ה ע״י ${info.inviter}`,
   '',
   `סה״כ נרשמים: ${info?.total??'—'} · מספר הרשמה ${regNo(p.attendeeId)}`,
  ].filter(l=>l!==false&&l!==null&&l!==undefined&&l!==0) as string[]
  const text=lines.join('\n').replace(/\n{3,}/g,'\n\n')
  // The conference banner goes out with the text as its caption, in one message;
  // if the image can't be sent, the text still goes out on its own.
  const banner=`${(process.env.NEXTAUTH_URL||'https://netivimportal.org').replace(/\/$/,'')}/veida/registration-banner.jpg`
  for(const m of admins as any[]){
   const chatId=toChatId(m.phone)
   if(!chatId)continue
   const r=await greenApi('sendFileByUrl',{chatId,urlFile:banner,fileName:'veida.jpg',caption:text},20000).catch(()=>null)
   if(!r?.ok||!r.data?.idMessage)await sendWhatsApp(m.phone,text).catch(()=>null)
  }
 }catch(e){console.error('[event-notify] managers',e instanceof Error?e.name:'error')}
}
