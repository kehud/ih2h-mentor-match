import { parseArgs } from 'node:util';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { initializeScriptFirebase, mentorIdentityCompatible } from './firebase-script-utils.mjs';
import { authInventory } from './migration-recovery.mjs';

const { values } = parseArgs({ options: { live: { type: 'boolean' }, emulator: { type: 'boolean' } } });
if (Boolean(values.live) === Boolean(values.emulator)) throw new Error('Choose --live or --emulator.');
const { app, target } = initializeScriptFirebase({
  live: values.live, requireFirestore: true, demoProject: 'demo-mentor-portal'
});
try {
  const db = getFirestore(app);
  const accounts = new Map((await authInventory(getAuth(app))).map(account => [account.uid, account]));
  const report = await db.runTransaction(async tx => {
    const [users, assignments, matches, directory] = await Promise.all(
      ['users', 'mentorAssignments', 'matches', 'adminMentors'].map(name => tx.get(db.collection(name)))
    );
    const roles = new Map(users.docs.map(doc => [doc.id, doc.data()]));
    const matchesById = new Map(matches.docs.map(doc => [doc.id, doc.data()]));
    const displayEmails = new Map(directory.docs.map(doc => [doc.id, doc.get('mentorEmail')]));
    const owners = new Map();
    for (const [uid, role] of roles) {
      if (role.role !== 'mentor') continue;
      const key = role.mentorKey;
      owners.set(key, [...(owners.get(key) ?? []), uid]);
    }
    const holds = [];
    for (const [key, uids] of owners) {
      if (typeof key !== 'string' || !key || key.includes('/') || uids.length !== 1) {
        holds.push({ path: 'users', uids, reason: 'Missing or non-unique mentor key' });
      }
    }
    for (const doc of assignments.docs) {
      const { mentorUid, menteeUid, matchId, assignedAt } = doc.data();
      const mentor = roles.get(mentorUid);
      const mentee = roles.get(menteeUid);
      const match = matchesById.get(matchId);
      const account = accounts.get(mentorUid);
      if (mentor?.role !== 'mentor' || mentor.mentorKey !== doc.id
          || owners.get(doc.id)?.length !== 1 || !account || typeof mentor.email !== 'string'
          || !mentorIdentityCompatible(account, mentor.email)) {
        holds.push({ path: doc.ref.path, reason: 'Mentor UID, key or provisioned Auth identity needs reconciliation' });
      }
      if (typeof mentor?.email !== 'string' || displayEmails.get(doc.id) !== mentor.email) {
        holds.push({ path: doc.ref.path, reason: 'Directory display address needs reconciliation with the canonical email' });
      }
      if (!(assignedAt instanceof Timestamp) || mentee?.role !== 'mentee'
          || mentee.selection?.matchId !== matchId || mentee.selection?.mentorKey !== doc.id
          || match?.menteeUid !== menteeUid || match?.mentorUid !== mentorUid
          || match?.mentorKey !== doc.id || match?.decision !== 'selected') {
        holds.push({ path: doc.ref.path, reason: 'Assignment, selected match or canonical lock does not agree' });
      }
    }
    return { target, assignments: assignments.size, holds };
  }, { readOnly: true });
  console.log(JSON.stringify(report, null, 2));
  if (report.holds.length) process.exitCode = 1;
} finally {
  await deleteApp(app);
}
