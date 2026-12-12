"use client"
import {useEffect,useState} from 'react'
import {uiRequest,uiMutation} from '@/lib/ui-request'
import {useToast} from '@/components/ui/Toast'

type Channel={id:number;name:string;code:string;url:string;registered:number}
type Data={base:string;total:number;none:number;channels:Channel[]}

/**
 * "קבוצות פרסום": one registration link per WhatsApp group / mailing list /
 * institution. Whoever registers through a group's link is tagged with it, and
 * the table shows how many registered from each group.
 */
export default function ChannelsPanel({eventId}:{eventId:number}){
 const {success,error:showError}=useToast()
 const [d,setD]=useState<Data|null>(null),[err,setErr]=useState(''),[names,setNames]=useState(''),[busy,setBusy]=useState(false)
 const [edit,setEdit]=useState<{id:number;name:string}|null>(null)
 async function load(){try{setD(await uiRequest(`/api/events/${eventId}/channels`));setErr('')}catch(e){setErr(e instanceof Error?e.message:'הטעינה נכשלה')}}
 useEffect(()=>{load()},[eventId]) // eslint-disable-line react-hooks/exhaustive-deps
 async function run(fn:()=>Promise<Data>,msg?:string){if(busy)return;setBusy(true);try{setD(await fn());if(msg)success(msg)}catch(e){showError(e instanceof Error?e.message:'הפעולה לא הושלמה')}finally{setBusy(false)}}
 function add(){const list=names.split(/\n|,|،/).map(s=>s.trim()).filter(Boolean);if(!list.length)return
  run(async()=>{const r=await uiMutation(`/api/events/${eventId}/channels`,'POST',{names:list});setNames('');return r},list.length===1?'הקבוצה נוספה':`${list.length} קבוצות נוספו`)}
 async function copy(text:string,msg:string){try{await navigator.clipboard.writeText(text);success(msg)}catch{showError('ההעתקה נכשלה — סמנו והעתיקו ידנית')}}
 const all=d?d.channels.map(c=>`${c.name}\n${c.url}`).join('\n\n'):''
 if(err)return <div className="ui-error" role="alert">{err} <button className="underline" onClick={load}>ניסיון נוסף</button></div>
 if(!d)return <p className="ui-note" role="status">טוען קבוצות…</p>
 const max=Math.max(1,...d.channels.map(c=>c.registered))
 return <div className="space-y-3">
  <p className="ui-note">לכל קבוצה (קבוצת וואטסאפ, מוסד, רשימת תפוצה) נוצר קישור הרשמה משלה. מי שנרשם דרך הקישור משויך לקבוצה אוטומטית, וכאן רואים כמה נרשמו מכל אחת.</p>
  <div className="rounded-[10px] border border-[#e1e8df] p-2.5 space-y-2">
   <label className="text-xs font-bold text-[#193d33]" htmlFor="ch-names">הוספת קבוצות — שם אחד בכל שורה</label>
   <textarea id="ch-names" value={names} onChange={e=>setNames(e.target.value)} rows={3} placeholder={'הפרגוד\nאברכים בני ברק\n...'} className="w-full px-3 py-2 rounded-[9px] border border-[#e1e8df] text-sm"/>
   <button onClick={add} disabled={busy||!names.trim()} className="px-3 py-2 bg-[#193d33] text-white rounded-[9px] text-sm font-bold disabled:opacity-50">{busy?'יוצר…':'צור קישורים'}</button>
  </div>
  <div className="flex flex-wrap gap-2 text-xs">
   <span className="px-2.5 py-1 rounded-full bg-[#f4f6f2] font-bold">סה״כ נרשמים: {d.total}</span>
   <span className="px-2.5 py-1 rounded-full bg-[#f4f6f2]">דרך קבוצות: {d.total-d.none}</span>
   <span className="px-2.5 py-1 rounded-full bg-[#f4f6f2]">ללא קבוצה (קישור כללי/ידני): {d.none}</span>
   {d.channels.length>0&&<button onClick={()=>copy(all,'כל הקישורים הועתקו')} className="px-2.5 py-1 rounded-full border border-[#28634e] text-[#28634e] font-bold">העתקת כל הקישורים</button>}
  </div>
  {d.channels.length===0?<div className="text-xs text-[#94A3B8] text-center py-4">אין עדיין קבוצות לאירוע</div>:
  <div className="max-h-80 overflow-y-auto space-y-1.5">
   {d.channels.map(c=><div key={c.id} className="flex items-center gap-2 px-3 py-2 rounded-[9px] border border-[#e1e8df]">
    <div className="flex-1 min-w-0">
     {edit?.id===c.id?<div className="flex gap-1.5"><input autoFocus value={edit.name} onChange={e=>setEdit({id:c.id,name:e.target.value})} onKeyDown={e=>{if(e.key==='Enter')run(async()=>{const r=await uiMutation(`/api/events/${eventId}/channels`,'PATCH',edit);setEdit(null);return r})}} className="flex-1 px-2 py-1 rounded-[7px] border border-[#e1e8df] text-sm"/>
      <button disabled={busy} onClick={()=>run(async()=>{const r=await uiMutation(`/api/events/${eventId}/channels`,'PATCH',edit);setEdit(null);return r})} className="text-xs px-2 rounded-[6px] bg-[#193d33] text-white">שמירה</button></div>
     :<button className="text-sm font-semibold text-right" title="שינוי שם" onClick={()=>setEdit({id:c.id,name:c.name})}>{c.name}</button>}
     <div className="text-[11px] text-[#94A3B8] truncate" dir="ltr">{c.url}</div>
     <div className="h-1.5 mt-1 rounded-full bg-[#f4f6f2] overflow-hidden"><div className="h-full bg-[#28634e]" style={{width:`${c.registered/max*100}%`}}/></div>
    </div>
    <span className="text-sm font-bold text-[#193d33] min-w-[3.5rem] text-center">{c.registered}<span className="block text-[10px] font-normal text-[#63756b]">נרשמו</span></span>
    <button onClick={()=>copy(c.url,`הקישור של "${c.name}" הועתק`)} className="text-xs px-2 py-1 rounded-[6px] border border-[#28634e] text-[#28634e] whitespace-nowrap">העתקה</button>
    <button disabled={busy} aria-label={`הסרת הקבוצה ${c.name}`} title="הסרה מהרשימה (הקישור ימשיך לעבוד)" onClick={()=>{if(confirm(`להסיר את "${c.name}" מהרשימה? הקישור ימשיך לעבוד והנרשמים יישארו משויכים.`))run(()=>uiMutation(`/api/events/${eventId}/channels`,'DELETE',{id:c.id}),'הקבוצה הוסרה')}} className="text-xs px-2 py-1 rounded-[6px] border border-[#e1e8df] text-[#94A3B8] hover:text-[#a74450]">✕</button>
   </div>)}
  </div>}
 </div>
}
