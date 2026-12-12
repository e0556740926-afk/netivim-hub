import {NextRequest,NextResponse} from 'next/server'
import {randomBytes} from 'crypto'
import sql from '@/lib/db'
import {currentUser} from '@/lib/auth-server'
import {accessLevel} from '@/lib/permission-matrix'
import {hasColumn} from '@/lib/schema'

/**
 * Publicity groups ("קבוצות פרסום") of an event: each group gets its own
 * registration link (?g=<code>), and every registrant who came through it is
 * tagged with channel_id — so the event shows how many registered from each group.
 */
async function ctx(req:NextRequest,id:number){
 const me=await currentUser(req)
 if(!me)return {error:NextResponse.json({error:'יש להתחבר למערכת'},{status:401})}
 if(accessLevel(me as any,'events')==='NONE')return {error:NextResponse.json({error:'אין הרשאה'},{status:403})}
 if(!await hasColumn('event_attendees','channel_id'))return {error:NextResponse.json({error:'יש להחיל את מיגרציית קבוצות הפרסום'},{status:503})}
 const [event]=await sql`SELECT id,name,slug FROM events WHERE id=${id} LIMIT 1`
 if(!event)return {error:NextResponse.json({error:'האירוע לא נמצא'},{status:404})}
 return {me,event}
}
const origin=(req:NextRequest)=>(process.env.NEXTAUTH_URL||req.nextUrl.origin).replace(/\/$/,'')
const code=()=>{const a='abcdefghjkmnpqrstuvwxyz23456789';return [...randomBytes(6)].map(b=>a[b%a.length]).join('')}

async function list(req:NextRequest,event:any){
 const rows=await sql`SELECT c.id,c.name,c.code,c.created_at,
   (SELECT count(*)::int FROM event_attendees a WHERE a.event_id=c.event_id AND a.channel_id=c.id AND a.companion_of IS NULL AND a.declined_at IS NULL) AS registered
  FROM event_channels c WHERE c.event_id=${event.id} AND c.deleted_at IS NULL ORDER BY registered DESC, c.name`
 const [t]=await sql`SELECT count(*)::int AS total,count(*) FILTER (WHERE channel_id IS NULL)::int AS none FROM event_attendees WHERE event_id=${event.id} AND companion_of IS NULL AND declined_at IS NULL`
 const base=`${origin(req)}/register/${encodeURIComponent(event.slug)}`
 return NextResponse.json({base,total:t?.total??0,none:t?.none??0,channels:rows.map((r:any)=>({...r,url:`${base}?g=${r.code}`}))})
}

export async function GET(req:NextRequest,c:{params:Promise<{id:string}>}){
 const x=await ctx(req,Number((await c.params).id));if('error' in x)return x.error
 return list(req,x.event)
}

/** Adds groups: {names:["הפרגוד","..."]} — one link per name; an existing name is not duplicated. */
export async function POST(req:NextRequest,c:{params:Promise<{id:string}>}){
 const x=await ctx(req,Number((await c.params).id));if('error' in x)return x.error
 const d=await req.json().catch(()=>({}))
 const names=[...new Set((Array.isArray(d.names)?d.names:[]).map((n:unknown)=>String(n??'').replace(/\s+/g,' ').trim().slice(0,120)).filter(Boolean))] as string[]
 if(!names.length)return NextResponse.json({error:'יש להזין לפחות שם קבוצה אחד'},{status:400})
 if(names.length>200)return NextResponse.json({error:'עד 200 קבוצות בכל פעם'},{status:400})
 const existing=new Set((await sql`SELECT name FROM event_channels WHERE event_id=${x.event.id} AND deleted_at IS NULL`).map((r:any)=>r.name))
 for(const name of names){
  if(existing.has(name))continue
  for(let i=0;i<5;i++){try{await sql`INSERT INTO event_channels(event_id,name,code,created_by) VALUES(${x.event.id},${name},${code()},${x.me.id})`;break}catch(e){if(i===4)throw e}}
 }
 return list(req,x.event)
}

/** Renames a group: {id,name}. Its link stays the same. */
export async function PATCH(req:NextRequest,c:{params:Promise<{id:string}>}){
 const x=await ctx(req,Number((await c.params).id));if('error' in x)return x.error
 const d=await req.json().catch(()=>({}))
 const name=String(d.name??'').replace(/\s+/g,' ').trim().slice(0,120)
 if(!name)return NextResponse.json({error:'שם הקבוצה ריק'},{status:400})
 await sql`UPDATE event_channels SET name=${name} WHERE id=${Number(d.id)} AND event_id=${x.event.id}`
 return list(req,x.event)
}

/** Removes a group from the list. Its link keeps working and past registrants keep their tag. */
export async function DELETE(req:NextRequest,c:{params:Promise<{id:string}>}){
 const x=await ctx(req,Number((await c.params).id));if('error' in x)return x.error
 const d=await req.json().catch(()=>({}))
 await sql`UPDATE event_channels SET deleted_at=now() WHERE id=${Number(d.id)} AND event_id=${x.event.id}`
 return list(req,x.event)
}
