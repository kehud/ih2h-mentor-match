import { parseArgs } from 'node:util';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { digest, initializeScriptFirebase } from './firebase-script-utils.mjs';
import { authInventory, encode, sameFirestoreValue } from './migration-recovery.mjs';

const validators = {
  status: value => value === 'active' || value === 'inactive',
  createdAt: value => value instanceof Timestamp,
  firstSelectionAt: value => value instanceof Timestamp,
  feedbackActionCount: value => typeof value === 'bigint' && value >= 0n && value <= 5n
};
const mailbox = value => typeof value === 'string' ? value.trim().toLowerCase() : '';

async function inspect(db, tx, accounts, target) {
  const [legacy, users, matches, assignments] = await Promise.all([
    tx.get(db.collection('mentees')), tx.get(db.collection('users')), tx.get(db.collection('matches')),
    tx.get(db.collection('mentorAssignments'))
  ]);
  const byUid = new Map(users.docs.map(user => [user.id, user]));
  const holds = [];
  const changes = [];
  for (const match of matches.docs) {
    const uid = match.get('menteeUid');
    if (typeof uid !== 'string' || byUid.get(uid)?.get('role') !== 'mentee'
        || (match.get('menteeId') !== undefined && match.get('menteeId') !== uid)) {
      holds.push({ path: match.ref.path, issue: 'Canonical match ownership requires reconciliation' });
    }
  }
  const byMatch = new Map(matches.docs.map(match => [match.id, match]));
  const byMentor = new Map(assignments.docs.map(assignment => [assignment.id, assignment]));
  const validKey = value => typeof value === 'string' && value.length > 0 && !value.includes('/');
  function consistent(uid, matchId, mentorKey) {
    const match = byMatch.get(matchId);
    const assignment = byMentor.get(mentorKey);
    const lock = byUid.get(uid)?.get('selection');
    return validKey(uid) && validKey(matchId) && validKey(mentorKey)
      && lock?.matchId === matchId && lock.mentorKey === mentorKey
      && match?.get('menteeUid') === uid && match.get('mentorKey') === mentorKey
      && match.get('decision') === 'selected' && assignment?.get('menteeUid') === uid
      && assignment.get('assignedAt') instanceof Timestamp
      && (assignment.get('matchId') ?? matchId) === matchId
      && (assignment.get('mentorUid') === undefined || assignment.get('mentorUid') === match.get('mentorUid'));
  }
  for (const user of users.docs) {
    const lock = user.get('selection');
    if (lock !== undefined && !consistent(user.id, lock?.matchId, lock?.mentorKey)) {
      holds.push({ path: user.ref.path, issue: 'Canonical selection does not reconcile' });
    }
  }
  for (const match of matches.docs) {
    if (match.get('decision') === 'selected' && !consistent(match.get('menteeUid'), match.id, match.get('mentorKey'))) {
      holds.push({ path: match.ref.path, issue: 'Selected match does not reconcile' });
    }
  }
  for (const assignment of assignments.docs) {
    const uid = assignment.get('menteeUid');
    const matchId = assignment.get('matchId') ?? byUid.get(uid)?.get('selection.matchId');
    if (!consistent(uid, matchId, assignment.id)) {
      holds.push({ path: assignment.ref.path, issue: 'Active assignment does not reconcile' });
    }
  }
  for (const source of legacy.docs) {
    const fields = Object.entries(validators).filter(([field]) => source.get(field) !== undefined);
    if (!fields.length) continue;
    const user = byUid.get(source.id);
    const email = mailbox(accounts.get(source.id)?.email);
    const addresses = [source.get('email'), user?.get('email')].filter(value => value !== undefined);
    if (user?.get('role') !== 'mentee' || !email || !addresses.length
        || addresses.some(value => mailbox(value) !== email)) {
      holds.push({ path: source.ref.path, issue: 'Legacy metadata owner does not reconcile with the mentee role and Auth' });
      continue;
    }
    const updates = {};
    for (const [field, valid] of fields) {
      const value = source.get(field);
      const stored = user.get(field);
      // Feedback advances after cutover. A higher valid canonical count already includes the baseline.
      if (!valid(value) || (stored !== undefined && (!valid(stored)
          || (!sameFirestoreValue(stored, value) && !(field === 'feedbackActionCount' && stored > value))))) {
        holds.push({ path: user.ref.path, field, issue: 'Unsupported or conflicting metadata' });
      } else if (stored === undefined) {
        updates[field] = value;
      }
    }
    if (Object.keys(updates).length) changes.push({ source, user, updates, email });
  }
  const confirmation = digest(JSON.stringify({
    target, holds, changes: changes.map(({ source, user, updates, email }) =>
      [user.id, email, encode(source.updateTime), encode(user.updateTime), encode(updates)])
  }));
  return { holds, changes, confirmation };
}

async function main() {
  const { values } = parseArgs({ options: {
    live: { type: 'boolean' }, emulator: { type: 'boolean' },
    'dry-run': { type: 'boolean' }, confirm: { type: 'string' }
  } });
  const { live, emulator, confirm } = values;
  if (Boolean(live) === Boolean(emulator)
      || Boolean(values['dry-run']) === Boolean(confirm)
      || (confirm && !/^[a-f0-9]{64}$/.test(confirm))) {
    throw new Error('Usage: node scripts/migration-mentee-metadata.mjs (--live|--emulator) (--dry-run|--confirm <sha256>)');
  }
  if (live) throw new Error('The legacy metadata backfill is emulator-only. Use the retirement audit for live verification.');
  const { app, target } = initializeScriptFirebase({
    live, requireFirestore: true, demoProject: 'demo-mentee-metadata'
  });
  try {
    const db = getFirestore(app);
    db.settings({ useBigInt: true });
    const accounts = new Map((await authInventory(getAuth(app))).map(account => [account.uid, account]));
    const result = await db.runTransaction(async tx => {
      const { holds, changes, confirmation } = await inspect(db, tx, accounts, target);
      if (confirm) {
        if (holds.length || confirm !== confirmation || changes.length > 450) {
          throw new Error('Apply blocked by holds, a changed preview, or the atomic write limit. Run a fresh dry run.');
        }
        for (const { user, updates } of changes) tx.update(user.ref, updates);
      }
      return { target, mode: confirm ? 'apply' : 'dry-run', holds, confirmation,
        users: changes.length, fields: changes.reduce((count, change) => count + Object.keys(change.updates).length, 0) };
    }, { readOnly: !confirm });
    console.log(JSON.stringify(result, null, 2));
    if (result.holds.length) process.exitCode = 1;
  } finally {
    await deleteApp(app);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
