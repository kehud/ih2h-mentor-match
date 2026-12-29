// One-time additive cutover only. Never send, change assignment state or delete history.
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { digest, initializeScriptFirebase } from './firebase-script-utils.mjs';
import { encode, verifyBackup } from './migration-recovery.mjs';
import { verifiedReceipt } from './invitation-receipt.mjs';

class ReceiptCheckError extends Error {}

function check(ok, message) {
  if (!ok) throw new ReceiptCheckError(message);
}

const { values } = parseArgs({ options: {
  live: { type: 'boolean' }, emulator: { type: 'boolean' }, backup: { type: 'string' },
  'dry-run': { type: 'boolean' }, confirm: { type: 'string' }, 'writers-paused': { type: 'boolean' }
} });
const apply = values.confirm !== undefined;
check(!!values.live !== !!values.emulator && values.backup && apply !== !!values['dry-run']
  && (!apply || (values['writers-paused'] && /^[a-f0-9]{64}$/.test(values.confirm))),
'Choose target, --backup and either --dry-run or --confirm SHA --writers-paused.');
const { app, target } = initializeScriptFirebase({
  live: values.live, requireFirestore: true, demoProject: 'demo-mentor-import'
});
try {
  check(!values.live || target === 'mentor-mentee-mvp', 'Unexpected project.');
  const backup = verifyBackup(values.backup, target);
  const db = getFirestore(app);
  db.settings({ useBigInt: true });
  async function inspect(tx) {
    const originals = await tx.get(db.collection('mentorInvitations'));
    const archived = [...backup.paths.keys()].filter(p => p.startsWith('mentorInvitations/'));
    const [source] = originals.docs;
    check(originals.size === 1 && archived.length === 1 && archived[0] === source.ref.path
      && !backup.missingParents.some(p => p.startsWith('mentorInvitations/'))
      && /^[a-zA-Z0-9]{20}$/.test(source.id), 'Expected exactly one archived original.');
    const { state, mentorKey, menteeUid, assignedAt, recipient, invitedAt, messageId, sender } = source.data();
    check(state === 'sent' && typeof mentorKey === 'string' && mentorKey && !mentorKey.includes('/'),
      'Unresolved or invalid legacy delivery.');
    const [copy, assignment] = await tx.getAll(db.collection('invitations').doc(source.id),
      db.collection('mentorAssignments').doc(mentorKey));
    const uid = assignment.get('mentorUid');
    check(typeof uid === 'string' && uid && !uid.includes('/'), 'Missing assignment owner.');
    const user = await tx.get(db.collection('users').doc(uid));
    for (const doc of [source, copy, assignment, user]) {
      const saved = backup.paths.get(doc.ref.path);
      check(doc.exists && saved && isDeepStrictEqual(saved.data, encode(doc.data()))
        && isDeepStrictEqual(saved.updateTime, encode(doc.updateTime)), 'Backup mismatch.');
    }
    const sentReceipt = { state, mentorKey, menteeUid, assignedAt, recipient, invitedAt, messageId, sender };
    check(copy.get('sourcePath') === source.ref.path && copy.get('recipientUid') === uid
      && copy.get('history') === JSON.stringify(encode(source.data()))
      && verifiedReceipt({ ...copy.data(), sentReceipt }), 'Unverified invitation history.');
    check(assignment.get('invitationId') === source.id && assignment.get('invitationState') === state
      && assignment.get('menteeUid') === menteeUid && assignedAt.isEqual(assignment.get('assignedAt'))
      && invitedAt.isEqual(assignment.get('invitedAt')) && user.get('role') === 'mentor'
      && user.get('mentorKey') === mentorKey && user.get('email') === recipient,
    'Assignment or recipient mismatch.');
    if (Object.hasOwn(copy.data(), 'sentReceipt')) {
      check(isDeepStrictEqual(copy.get('sentReceipt'), sentReceipt), 'Conflicting receipt.');
      return { target, additions: 0, verified: true };
    }
    const confirmation = digest(JSON.stringify({ target, backup: backup.hash, path: copy.ref.path,
      sentReceipt: encode(sentReceipt) }));
    if (!apply) return { target, additions: 1, confirmation };
    check(values.confirm === confirmation && Date.now() - backup.started < 7200000, 'Stale preview.');
    return { ref: copy.ref, sentReceipt };
  }

  // The emulator can retain locks after a read-only transaction or a best-effort
  // rollback. Finish emulator previews and validation failures with an empty commit.
  const result = await db.runTransaction(async tx => {
    let plan;
    try {
      plan = await inspect(tx);
    } catch (error) {
      if (values.emulator && error instanceof ReceiptCheckError) return { error };
      throw error;
    }
    if (!apply || plan.verified) return plan;
    tx.update(plan.ref, { sentReceipt: plan.sentReceipt });
    return { target, additions: 1, applied: true };
  }, { readOnly: !apply && !values.emulator });
  if (result.error) throw result.error;
  console.log(JSON.stringify(result));
} finally {
  await deleteApp(app);
}
