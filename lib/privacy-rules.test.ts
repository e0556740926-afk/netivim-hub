import {describe,expect,it,vi,beforeEach} from 'vitest'
import {NextRequest} from 'next/server'
import {lawProblems} from './messaging/render'
import {noticeText,orgLabel,CONSENT_TEXTS} from './privacy-texts'
import {inSendingHours} from './messaging/core'
import {defaultRegistration} from './event-registration'

const mocks=vi.hoisted(()=>({sql:vi.fn(),column:vi.fn(),consent:vi.fn(),confirm:vi.fn()}))
vi.mock('@/lib/db',()=>({default:mocks.sql}))
vi.mock('@/lib/schema',()=>({hasColumn:mocks.column}))
vi.mock('@/lib/privacy',()=>({getPrivacyConfig:async()=>({}),publicPrivacy:()=>({}),recordMarketingConsent:mocks.consent}))
vi.mock('@/lib/event-notify',()=>({sendRegistrationConfirmation:mocks.confirm,notifyManagersOfRegistration:async()=>{}}))
import {POST} from '../app/api/event-registration/[slug]/route'

describe('spam-law checks (30א)',()=>{
 it('service messages about the event are exempt',()=>{expect(lawProblems('whatsapp',{text:'תזכורת: מחר האירוע'},'event_service')).toEqual([])})
 it('marketing WhatsApp needs "פרסומת" up front and a way to opt out',()=>{
  expect(lawProblems('whatsapp',{text:'הזמנה לאירוע הבא'},'marketing')).toHaveLength(2)
  expect(lawProblems('whatsapp',{text:'פרסומת: הזמנה לאירוע הבא\nלהסרה השיבו "הסר"'},'marketing')).toEqual([])
 })
 it('marketing email needs it in the subject; a donation request counts',()=>{
  expect(lawProblems('email',{subject:'ניוזלטר חנוכה'},'marketing')).toHaveLength(1)
  expect(lawProblems('email',{subject:'בקשת תרומה: חנוכה'},'marketing')).toEqual([])
 })
})
describe('privacy notice',()=>{
 it('fills the organisation and email when set',()=>{
  const t=noticeText('notice',{org_name:'עמותת נתיבים',org_reg:'580000000',privacy_email:'privacy@x.org'})
  expect(t).toContain('עמותת נתיבים (ע״ר 580000000)');expect(t).toContain('privacy@x.org')
 })
 it('falls back to a neutral name without inventing details',()=>{expect(orgLabel(null)).toBe('נתיבים — מרכז הכוון');expect(noticeText('notice',null)).not.toContain('{')})
 it('marketing box text says it can be removed with "הסר"',()=>{expect(CONSENT_TEXTS.marketing.text).toContain('הסר')})
})
describe('sending hours (Israel time)',()=>{
 it('10:00–19:59 only',()=>{
  expect(inSendingHours(new Date('2026-12-03T07:59:00Z'))).toBe(false) // 09:59 IL (winter, UTC+2)
  expect(inSendingHours(new Date('2026-12-03T08:00:00Z'))).toBe(true)
  expect(inSendingHours(new Date('2026-12-03T17:59:00Z'))).toBe(true)
  expect(inSendingHours(new Date('2026-12-03T18:00:00Z'))).toBe(false)
 })
})
describe('registration consent',()=>{
 const cfg={...defaultRegistration('בדיקה'),id:4,name:'בדיקה',enabled:true,version:1,status:'approved',page_design:'default',ask_age:false}
 const ctx={params:Promise.resolve({slug:'test-event'})}
 const body=(extra:any)=>new NextRequest('https://example.test/api/event-registration/test-event',{method:'POST',body:JSON.stringify({key:'00000000-0000-4000-8000-000000000001',version:1,answers:{name:'בדיקה',phone:'0500000000'},...extra}),headers:{'Content-Type':'application/json'}})
 beforeEach(()=>{vi.clearAllMocks();mocks.column.mockResolvedValue(true);mocks.sql.mockResolvedValue([]);mocks.consent.mockResolvedValue(7);mocks.confirm.mockResolvedValue(true)})
 it('registers without the marketing box and still sends the confirmation',async()=>{
  mocks.sql.mockResolvedValueOnce([cfg]).mockResolvedValueOnce([{attendee_id:5,is_waitlisted:false,already_registered:false}])
  const res=await POST(body({}),ctx);expect(res.status).toBe(200)
  expect(mocks.consent).not.toHaveBeenCalled();expect(mocks.confirm).toHaveBeenCalledTimes(1)
 })
 it('records the box when ticked',async()=>{
  mocks.sql.mockResolvedValueOnce([cfg]).mockResolvedValueOnce([{attendee_id:5,is_waitlisted:false,already_registered:false}])
  await POST(body({consent:{marketing:true}}),ctx)
  expect(mocks.consent).toHaveBeenCalledWith(expect.objectContaining({formRef:'event:4:form:v1:attendee:5'}))
 })
 it('under 18: no marketing even if the box was sent',async()=>{
  mocks.sql.mockResolvedValueOnce([{...cfg,ask_age:true}]).mockResolvedValueOnce([{attendee_id:5,is_waitlisted:false,already_registered:false}])
  await POST(body({consent:{marketing:true,age_band:'minor'}}),ctx);expect(mocks.consent).not.toHaveBeenCalled()
 })
 it('asks for the age when the event requires it',async()=>{
  mocks.sql.mockResolvedValueOnce([{...cfg,ask_age:true}])
  expect((await POST(body({}),ctx)).status).toBe(400)
 })
 it('does not confirm twice for someone already registered',async()=>{
  mocks.sql.mockResolvedValueOnce([cfg]).mockResolvedValueOnce([{attendee_id:5,is_waitlisted:false,already_registered:true}])
  await POST(body({}),ctx);expect(mocks.confirm).not.toHaveBeenCalled()
 })
})
