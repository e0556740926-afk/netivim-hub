// Privacy wording shown on every public form — client-safe (no server imports).
// Any change to a text must bump its version: consents are stored against the
// exact version that was on screen (consent_texts), so old records stay provable.

export const POLICY_PATH = '/privacy'

export type PrivacyPublic = {
  org_name: string
  org_reg: string
  privacy_email: string
  policy_version: string
}

export const CONSENT_TEXTS = {
  marketing: {
    version: 1,
    text: 'אני מאשר/ת לנתיבים לשלוח לי בוואטסאפ, ב-SMS ובמייל עדכונים, הזמנות לאירועים ומידע על מסלולים, כולל הודעות שיווקיות. אפשר להסיר בכל רגע במענה "הסר".',
  },
  companion: {
    version: 1,
    text: 'המלווה יודע שאני מעביר/ה את פרטיו לנתיבים לצורך אישור ההגעה לאירוע הזה בלבד.',
  },
  notice: {
    version: 1,
    text: 'הפרטים שתמלאו נשמרים במאגר המידע של {org}. הם ישמשו לניהול ההרשמה לאירוע הזה: אישור הרשמה, תזכורות, עדכונים על האירוע וקיום האירוע. ההודעות יישלחו בוואטסאפ ו/או במייל. הפרטים יוצגו לצוות נתיבים ולרכז שהזמין אתכם, ונשמרים אצל ספקי שירות שמפעילים עבורנו את המערכת (אחסון ענן ושליחת הודעות). לא נמכור אותם לאיש. אין חובה חוקית למסור את הפרטים, אבל בלעדיהם לא נוכל לרשום אתכם. אפשר לעיין במידע, לתקן אותו או לבקש למחוק אותו{email}.',
  },
  lead_notice: {
    version: 1,
    text: 'הפרטים נשמרים במאגר המידע של {org} ומועברים לרכז נתיבים ולמערכת ניהול הפניות שלנו, כדי שנוכל לחזור אליכם ולהמשיך לטפל בפנייה. לא נמכור אותם לאיש. אין חובה חוקית למסור את הפרטים, אבל בלעדיהם לא נוכל לחזור אליכם. אפשר לעיין במידע, לתקן אותו או לבקש למחוק אותו{email}.',
  },
} as const
export type ConsentKind = keyof typeof CONSENT_TEXTS

export const AGE_BANDS = { adult: 'מעל 18', minor: 'מתחת ל-18' } as const
export type AgeBand = keyof typeof AGE_BANDS

/** "נתיבים — מרכז הכוון (ע"ר 58-…)" — whatever has been filled in at /admin/privacy. */
export function orgLabel(p?: Partial<PrivacyPublic> | null) {
  const name = (p?.org_name || '').trim() || 'נתיבים — מרכז הכוון'
  const reg = (p?.org_reg || '').trim()
  return reg ? `${name} (ע״ר ${reg})` : name
}

/** The full notice paragraph for a form, with the organisation details filled in. */
export function noticeText(kind: 'notice' | 'lead_notice', p?: Partial<PrivacyPublic> | null) {
  const email = (p?.privacy_email || '').trim()
  return CONSENT_TEXTS[kind].text.replace('{org}', orgLabel(p)).replace('{email}', email ? ` בפנייה ל-${email}` : ' בפנייה אלינו')
}

/** Short footer for WhatsApp service messages. */
export function waPrivacyFooter(origin: string) {
  const host = origin.replace(/^https?:\/\//, '').replace(/\/$/, '')
  return `נתיבים — מרכז הכוון | פרטיות: ${host}${POLICY_PATH}\nלהפסקת הודעות על האירוע השיבו "הסר"`
}
