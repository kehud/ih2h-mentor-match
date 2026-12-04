import { mentorInvitation } from './email/mentor-invitation.mjs';
import { appUrl } from './email/password-setup-link.mjs';

const { subject, html } = mentorInvitation({
  mentorFirstName: 'Alex',
  menteeDisplayName: 'Jordan Lee',
  setupLink: `${appUrl}password-setup#mode=resetPassword&oobCode=preview-only&apiKey=preview-only`
});

console.error(`Subject: ${subject}`);
process.stdout.write(html + '\n');
