import { appUrl } from './password-setup-link.mjs';

const logoUrl = new URL('assets/ih2h-logo.png', appUrl).href;
const htmlEntities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, character => htmlEntities[character]);
}

export function welcomeEmail({ name, email, setupLink, resetId }, { test = false, liveTest = false } = {}) {
  const firstName = name.trim().split(/\s+/, 1)[0];
  const greeting = firstName ? `היי ${firstName},` : 'היי,';
  const subject = resetId ? 'בחירת סיסמה חדשה לתוכנית המנטורים'
    : 'תוכנית המנטורים של Israel Heart 2 Heart – בחירת המנטור שלך';
  const notice = liveTest ? 'זוהי הודעת בדיקה. הקישור מיועד לחשבון הבדיקה בלבד.'
    : 'זוהי הודעת בדיקה. הקישור ופרטי החשבון להמחשה בלבד.';
  const before = resetId ? ['הסיסמה שלך אופסה. כדי לחזור למערכת, יש לבחור סיסמה חדשה בקישור האישי.'] : [
    'שמחים לעדכן שהשלמנו עבורך את תהליך התאמת המנטורים במסגרת תוכנית המנטורים של Israel Heart 2 Heart.',
    'בהתבסס על השאלון שמילאת, תחומי העניין והמטרות שלך, בחרנו מספר מנטורים שאנחנו מאמינים שיכולים להתאים לך וללוות אותך בהמשך הדרך.',
    'כדי להתחיל, יש להגדיר סיסמה אישית באמצעות הכפתור הבא:'
  ];
  const action = resetId ? 'בחירת סיסמה חדשה' : 'הגדרת סיסמה אישית';
  const next = resetId ? 'לאחר הגדרת הסיסמה, ניתן להתחבר למערכת עם הסיסמה החדשה.'
    : 'לאחר הגדרת הסיסמה, ניתן להיכנס למערכת, להכיר את המנטורים ולבחור את מי שהכי מתאים לך.';
  const after = [
    ...(!resetId ? ['מומלץ לבצע את הבחירה בהקדם, מכיוון שזמינות המנטורים עשויה להשתנות בהתאם לבחירות של משתתפים נוספים בתוכנית.'] : []),
    'אם הקישור פג תוקף, ניתן לבקש קישור חדש באמצעות "שכחתי סיסמה" במסך ההתחברות.',
    'אם יש לך שאלות, התלבטויות או צורך בעזרה בבחירה, אני כאן בשבילך.',
    'בהצלחה רבה!'
  ];
  const signature = ['אהוד', 'ראש תוכנית המנטורים', 'Israel Heart 2 Heart'];
  const paragraph = value => `<p style="margin:0 0 16px">${escapeHtml(value)}</p>`;
  return {
    subject: `${test ? '[בדיקה] ' : ''}${subject}`,
    text: [greeting, ...(test ? [notice] : []), ...before, `${action}: ${setupLink}`, next,
      `כתובת המייל להתחברות: ${email}`, ...after, signature.join('\n')].join('\n\n'),
    html: `<!doctype html>
<html lang="he" dir="rtl">
<head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body dir="rtl" style="margin:0;background:#f3f5f4">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f5f4">
<tr><td align="center" style="padding:24px 12px">
<!--[if mso]><table role="presentation" width="600" align="center" cellspacing="0" cellpadding="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#fff;border:1px solid #dce6df;border-radius:14px">
<tr><td dir="rtl" align="center" bgcolor="#ffffff" style="padding:24px 20px;border-bottom:1px solid #dce6df">
<img src="${logoUrl}" alt="Israel Heart 2 Heart" width="102" height="102" border="0" style="display:block;margin:0 auto;border:0;outline:none;color:#0053be;font:14px Arial,sans-serif">
<h1 dir="rtl" style="margin:6px 0 0;color:#0053be;font-family:'Noto Sans Hebrew','Arial Hebrew',Arial,sans-serif;font-size:20.4px;line-height:32.3px;font-weight:700">תוכנית המנטורים</h1>
</td></tr>
<tr><td dir="rtl" align="right" style="padding:24px;color:#20362c;font:16px/1.65 Arial,sans-serif;overflow-wrap:anywhere">
${paragraph(greeting)}
${test ? paragraph(notice) : ''}
${before.map(paragraph).join('\n')}
<p style="margin:22px 0;text-align:center"><a href="${escapeHtml(setupLink)}" style="display:inline-block;padding:9.6px 19.2px;font-size:12.8px;line-height:1.65;background:#176b45;color:#fff;border-radius:8px;text-decoration:none;font-weight:bold">${action}</a></p>
${paragraph(next)}
<p style="margin:0 0 16px">כתובת המייל להתחברות: <bdi dir="ltr">${escapeHtml(email)}</bdi></p>
${after.map(paragraph).join('\n')}
<p style="margin:0"><strong>${signature[0]}</strong><br>${signature[1]}<br><span dir="ltr">${signature[2]}</span></p>
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body>
</html>`
  };
}
