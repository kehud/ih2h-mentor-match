import { appUrl } from './password-setup-link.mjs';
import { emailAction, emailParagraph, emailSignature, escapeHtml, renderProgramEmail } from './program-template.mjs';

const subject = 'Welcome to the IH2H Mentor Program';
const action = 'Set Your Password';
const signature = ['Ehud', 'Head of the Mentor Program', 'Israel Heart 2 Heart'];
const welcome = "We're excited to welcome you to the next step of our Mentor Program!";
const portal = 'Your personal mentor portal is ready. You can learn more about your mentee, explore your areas of connection, and find their contact details to begin your mentoring journey.';
const password = 'To get started, please set your personal password using the button below.';
const thanks = 'Thank you for your commitment, support, and for being part of this meaningful journey.';
const closing = 'Warm regards,';

export function mentorInvitation({ mentorFirstName, menteeDisplayName, setupLink }) {
  const url = new URL(setupLink);
  if (url.origin !== new URL(appUrl).origin || url.pathname !== '/password-setup'
      || url.username || url.password || url.search || !url.hash) {
    throw new Error('Invalid mentor setup link.');
  }
  const name = menteeDisplayName?.trim();
  if (!name) throw new Error('An approved mentee display name is required.');
  const greeting = `Dear ${mentorFirstName?.trim() || 'Mentor'},`;
  const card = `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:0 0 16px;background:#f3f5f4;border:1px solid #dce6df;border-radius:8px">
<tr><td align="center" style="padding:16px 20px;color:#20362c;font:16px/1.65 Arial,sans-serif">
<p style="margin:0 0 4px;color:#176b45;font-size:12.8px;font-weight:bold">Your Mentee</p>
<p style="margin:0;font-size:20.4px;font-weight:bold"><bdi>${escapeHtml(name)}</bdi></p>
</td></tr></table>`;
  return {
    subject,
    text: [greeting, welcome, `Your Mentee\n${name}`, portal, password,
      `${action}: ${url.href}`, thanks, closing, signature.join('\n')].join('\n\n'),
    html: renderProgramEmail({
      lang: 'en', dir: 'ltr', heading: 'Mentor Program',
      body: [
        ...[greeting, welcome].map(emailParagraph),
        card, emailParagraph(portal), emailParagraph(password), emailAction(action, url.href),
        emailParagraph(thanks), emailParagraph(closing), emailSignature(signature)
      ].join('\n')
    })
  };
}
