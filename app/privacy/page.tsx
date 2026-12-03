import type { Metadata } from "next"
import { getPrivacyConfig } from "@/lib/privacy"
import { orgLabel } from "@/lib/privacy-texts"
import "./privacy.css"

export const metadata: Metadata = { title: "מדיניות פרטיות · נתיבים", robots: { index: true, follow: false } }
export const dynamic = "force-dynamic"

/**
 * Public privacy policy (linked from every form and every event message).
 * Plain Hebrew, ten short sections, versioned — the version is stored with
 * every consent. Organisation details come from /admin/privacy.
 */
export default async function PrivacyPage() {
  const c = await getPrivacyConfig()
  const org = orgLabel(c)
  const email = c.privacy_email || ""
  const contactLine = [c.privacy_contact && `איש הקשר לענייני פרטיות: ${c.privacy_contact}`, email && `מייל: ${email}`].filter(Boolean).join(" · ")
  return <main className="pv" dir="rtl" lang="he"><article className="pv-doc">
    <header>
      <h1>מדיניות פרטיות</h1>
      <p className="pv-meta">גרסה {c.policy_version} · עודכנה {c.policy_date}</p>
    </header>
    <p className="pv-lead">כאן מוסבר בקצרה איזה מידע אנחנו אוספים כשנרשמים לאירוע של נתיבים, משאירים פרטים או מקבלים מאיתנו הודעות, למה, מי רואה אותו, כמה זמן נשמור אותו ומה הזכויות שלכם.</p>

    <h2>1. מי אנחנו</h2>
    <p>{org}, מרכז הכוון לצעירים חרדים.{c.org_address && <> כתובת: {c.org_address}.</>}</p>
    {contactLine && <p>{contactLine}</p>}

    <h2>2. אילו פרטים אנחנו אוספים</h2>
    <ul>
      <li>פרטים שתמלאו בטופס: שם, טלפון, מייל, עיר, תפקיד וארגון, ותשובות לשאלות שבטופס.</li>
      <li>במתעניינים במסלול: גם גיל ופרטים שתבחרו לספר לנו.</li>
      <li>פרטי מלווה, אם הוספתם מלווה לאירוע.</li>
      <li>הודעות שכתבתם לבוט שלנו בוואטסאפ, והאם הגעתם לאירוע.</li>
      <li>אם סימנתם הסכמה לדיוור: מתי, באיזה טופס ובאיזה נוסח.</li>
    </ul>

    <h2>3. למה</h2>
    <ul>
      <li>ניהול ההרשמה לאירוע וקיום האירוע: אישור הרשמה, תזכורות, פרטי הגעה ועדכונים על האירוע.</li>
      <li>הכוונה וליווי למסלולים — רק למי שביקש שנחזור אליו.</li>
      <li>דיוור (עדכונים, הזמנות לאירועים אחרים ומידע על מסלולים) — רק למי שסימן הסכמה.</li>
      <li>סטטיסטיקה מצרפית שלא מזהה אף אחד.</li>
    </ul>
    <p>לא נשתמש במידע למטרה אחרת בלי לבקש את הסכמתכם.</p>

    <h2>4. מי רואה את המידע</h2>
    <p>צוות נתיבים והרכזים שלנו. כדי להפעיל את המערכת אנחנו נעזרים בספקי שירות, שמעבדים את המידע עבורנו בלבד:</p>
    <table><thead><tr><th>שירות</th><th>ספק</th></tr></thead><tbody>
      <tr><td>אחסון האתר ומסד הנתונים</td><td>Netlify, Neon</td></tr>
      <tr><td>שליחת מייל</td><td>Resend</td></tr>
      <tr><td>וואטסאפ</td><td>Green API</td></tr>
      <tr><td>SMS</td><td>019</td></tr>
      <tr><td>ניהול פניות ומעקב (למי שביקש ליווי)</td><td>Salesforce, דרך Make</td></tr>
      <tr><td>מענה הבוט לשאלות על המסלולים</td><td>Anthropic</td></tr>
    </tbody></table>
    <p>אנחנו לא מוכרים מידע ולא מעבירים אותו לשיווק של אחרים.</p>

    <h2>5. העברה לחו״ל</h2>
    <p>חלק מהשרתים של ספקי השירות נמצאים מחוץ לישראל, בעיקר בארצות הברית. ההעברה נעשית רק לצורך הפעלת השירותים שלמעלה.</p>

    <h2>6. הודעות שתקבלו</h2>
    <div className="pv-box">
      <p><b>הודעות על אירוע שנרשמתם אליו</b> — אישור הרשמה, תזכורת, פרטי הגעה, שינוי או ביטול. אלה הודעות שירות, ונשלחות לכל נרשם.</p>
      <p><b>דיוור</b> — הזמנות לאירועים אחרים, עדכונים, קמפיינים ובקשות תרומה. נשלח רק למי שסימן הסכמה, ומסומן במילה ״פרסומת״.</p>
    </div>
    <p>הסרה בכל רגע: השיבו <b>״הסר״</b> להודעת וואטסאפ או SMS, לחצו על קישור ההסרה במייל{email && <>, או כתבו ל-{email}</>}. ההסרה חלה מיד ועל כל הערוצים.</p>

    <h2>7. קטינים</h2>
    <p>נרשמים מתחת לגיל 18 מקבלים רק הודעות שירות על האירוע שנרשמו אליו, בלי דיוור.</p>

    <h2>8. כמה זמן שומרים</h2>
    <table><thead><tr><th>מידע</th><th>כמה זמן</th></tr></thead><tbody>
      <tr><td>נרשם לאירוע שלא הסכים לדיוור ולא ביקש ליווי</td><td>12 חודשים אחרי האירוע, ואז נשאר רק כמספר בסטטיסטיקה</td></tr>
      <tr><td>פרטי מלווה</td><td>30 יום אחרי האירוע</td></tr>
      <tr><td>תשובות חופשיות בטופס</td><td>12 חודשים</td></tr>
      <tr><td>מי שהסכים לדיוור</td><td>עד ביטול ההסכמה, או 24 חודשים בלי שום קשר</td></tr>
      <tr><td>תיעוד הסכמות, הסרות והודעות שנשלחו</td><td>7 שנים (לצורך הוכחה)</td></tr>
    </tbody></table>

    <h2>9. הזכויות שלכם</h2>
    <p>לעיין במידע שלכם, לבקש לתקן אותו, לבקש למחוק אותו ולבטל הסכמה לדיוור. נענה תוך 30 יום{email && <> — כתבו ל-{email}</>}. אפשר גם לפנות לרשות להגנת הפרטיות.</p>

    <h2>10. אבטחה ושינויים</h2>
    <p>הגישה למידע מוגבלת לצוות שצריך אותו לעבודתו, החיבור מוצפן ופעולות במערכת נרשמות ביומן. אם נשנה את המדיניות, נעדכן כאן את מספר הגרסה ואת התאריך.</p>

    <p className="pv-foot">{org} · מדיניות פרטיות גרסה {c.policy_version}</p>
  </article></main>
}
