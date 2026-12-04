import { emailAction, emailParagraph as paragraph, emailSignature, escapeHtml, renderProgramEmail } from './program-template.mjs';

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
  return {
    subject: `${test ? '[בדיקה] ' : ''}${subject}`,
    text: [greeting, ...(test ? [notice] : []), ...before, `${action}: ${setupLink}`, next,
      `כתובת המייל להתחברות: ${email}`, ...after, signature.join('\n')].join('\n\n'),
    html: renderProgramEmail({
      lang: 'he', dir: 'rtl', heading: 'תוכנית המנטורים',
      body: `${paragraph(greeting)}
${test ? paragraph(notice) : ''}
${before.map(paragraph).join('\n')}
${emailAction(action, setupLink)}
${paragraph(next)}
<p style="margin:0 0 16px">כתובת המייל להתחברות: <bdi dir="ltr">${escapeHtml(email)}</bdi></p>
${after.map(paragraph).join('\n')}
${emailSignature(signature)}`
    })
  };
}
