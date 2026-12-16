import { mailbox } from './message.mjs';

export async function resolveWelcomeRecipients({ auth, db }, { selection, rows }) {
  const mentees = db.collection('menteeProfiles');
  if (selection?.cohort !== undefined) {
    const snapshot = await mentees.where('cohort', '==', selection.cohort).get();
    rows = await Promise.all(snapshot.docs.map(async (profile, index) => ({
      email: (await db.doc(`users/${profile.id}`).get()).get('email'), uid: profile.id, record: index + 1
    })));
  } else if (selection?.emails) {
    rows = selection.emails.map((email, index) => ({ email, record: index + 1 }));
  }
  if (!rows.length) throw new Error('No matching mentees were found.');

  const recipients = new Map();
  const errors = [];
  for (const row of rows) {
    try {
      if (typeof row.email !== 'string') throw new Error();
      const email = mailbox(row.email);
      const user = await auth.getUserByEmail(email);
      if (user.disabled || (row.uid && user.uid !== row.uid) ||
          !user.providerData.some(provider => provider.providerId === 'password') ||
          user.customClaims?.admin || user.customClaims?.role === 'admin' || user.customClaims?.role === 'mentor') {
        throw new Error();
      }
      const [role, profile, mentors] = await Promise.all([
        db.doc(`users/${user.uid}`).get(),
        mentees.doc(user.uid).get(),
        db.collection('users').where('email', '==', email).get()
      ]);
      if (role.get('role') !== 'mentee' || !profile.exists || profile.get('uid') !== user.uid || mentors.docs.some(doc => doc.get('role') === 'mentor') ||
          (role.get('email') !== undefined && mailbox(role.get('email')) !== email) ||
          !['active', undefined].includes(role.get('status'))) throw new Error();
      const parts = [profile.get('firstName'), profile.get('lastName')];
      const cohort = profile.get('cohort') ?? '';
      if (parts.some(part => part != null && typeof part !== 'string') ||
          typeof cohort !== 'string' || (selection?.cohort !== undefined && cohort !== selection.cohort)) throw new Error();
      recipients.set(email, { record: row.record, email, name: parts.filter(Boolean).join(' ').trim() || profile.get('displayName') || '',
        cohort, ...(row.resetId ? { resetId: row.resetId } : {}) });
    } catch {
      errors.push({ record: row.record, issue: 'Could not verify an eligible mentee account and profile.' });
    }
  }
  return { rows: [...recipients.values()], errors };
}
