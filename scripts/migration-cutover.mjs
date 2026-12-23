import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { digest, ensurePrivateDirectory, initializeScriptFirebase, writeOnce } from './firebase-script-utils.mjs';
import { authInventory, encode, outputRoot, project, sameFirestoreValue } from './migration-recovery.mjs';
import { isApprovedProfile } from './approved-profile.mjs';

const sources = ['users', 'mentees', 'mentorProfiles', 'menteeProfiles', 'mentorAssignments',
  'matches', 'mentorBindings', 'mentorSharedProfiles', 'menteeSharedMentorProfiles', 'mentorInvitations', 'invitations'];
const shareableFields = new Set(['uid', 'displayName', 'firstName', 'lastName', 'cohort', 'languages',
  'summaryEn', 'summaryHe', ...['personalBackground', 'professionalBackground', 'goals', 'interests', 'hobbies']
    .flatMap(key => [key + 'En', key + 'He'])]);
const historicalStates = ['sent', 'failed'];
const json = value => JSON.stringify(value, null, 2) + '\n';
const rulesHash = () => digest(readFileSync(new URL('../firestore.rules', import.meta.url)));
const key = value => typeof value === 'string' && value.length > 0 && !value.includes('/');
const version = snap => snap.exists ? encode(snap.updateTime) : null;
const sameTime = (left, right) => left instanceof Timestamp && right instanceof Timestamp && left.isEqual(right);
const email = value => typeof value === 'string' ? value.trim().toLowerCase() : '';

function requireState(condition, message) {
  if (!condition) throw new Error(message);
}

function accountEvidence(accounts) {
  return digest(json(accounts.map(({ uid, email, disabled, providers, metadata, tenantId }) =>
    ({ uid, email, disabled, providers, createdAt: metadata.creationTime, tenantId }))));
}

// Cutover adds only locks, lookup records, restricted disclosures and missing
// historical copies. Canonical profile content and all source records stay intact.
async function makePlan(db, tx, accounts, target) {
  const tables = await Promise.all(sources.map(name => tx.get(db.collection(name))));
  const docs = new Map(tables.flatMap(table => table.docs.map(doc => [doc.ref.path, doc])));
  const table = name => tables[sources.indexOf(name)].docs;
  const get = (name, id) => key(id) ? docs.get(name + '/' + id)?.data() : undefined;
  const auth = new Map(accounts.map(account => [account.uid, account]));
  const snapshots = new Map(docs);
  const holds = [];
  const operations = [];
  const assignments = new Map();
  const pairs = new Set();
  const hold = (path, reason) => holds.push({ path, reason });

  async function stage(targetPath, fields, lock = false) {
    const snapshot = snapshots.get(targetPath) ?? await tx.get(db.doc(targetPath));
    snapshots.set(targetPath, snapshot);
    const current = lock ? snapshot.get('selection') : snapshot.data();
    if (sameFirestoreValue(current, fields)) return;
    if (current !== undefined || (lock && !snapshot.exists)) {
      hold(targetPath, 'Existing target conflicts. Preserve it and reconcile manually.');
      return;
    }
    operations.push({ path: targetPath, lock, fields, priorVersion: version(snapshot) });
  }

  function verifiedPair(mentorKey, mentorUid, menteeUid) {
    const mentor = get('users', mentorUid);
    const mentee = get('users', menteeUid);
    return key(mentorKey) && mentor?.role === 'mentor' && mentee?.role === 'mentee'
      && mentor.mentorKey === mentorKey && get('mentorBindings', mentorKey)?.uid === mentorUid
      && auth.has(mentorUid) && auth.has(menteeUid);
  }

  function matchAgrees(match, mentorKey, mentorUid, menteeUid) {
    return match?.mentorKey === mentorKey && match.mentorUid === mentorUid
      && (match.menteeUid ?? match.menteeId) === menteeUid
      && (match.menteeId ?? menteeUid) === menteeUid;
  }

  for (const name of ['mentorProfiles', 'menteeProfiles']) {
    for (const doc of table(name)) {
      if (doc.get('uid') !== doc.id || !Object.keys(doc.data()).every(field => shareableFields.has(field))) {
        hold(doc.ref.path, 'Canonical profile has a conflicting UID or fields outside the shareable allowlist.');
      }
    }
  }

  for (const doc of table('matches')) {
    const { mentorKey, mentorUid, menteeUid } = doc.data();
    const pair = JSON.stringify([mentorUid, menteeUid]);
    if (!verifiedPair(mentorKey, mentorUid, menteeUid) || !matchAgrees(doc.data(), mentorKey, mentorUid, menteeUid)
      || !get('mentorProfiles', mentorUid) || pairs.has(pair)) {
      hold(doc.ref.path, 'Recommendation ownership, mentor identity or pair uniqueness does not reconcile.');
      continue;
    }
    pairs.add(pair);
    await stage(`mentorProfiles/${mentorUid}/recommendationAccess/${menteeUid}`, { matchId: doc.id });
  }

  for (const doc of table('mentorAssignments')) {
    const { mentorUid, menteeUid, matchId, assignedAt } = doc.data();
    const match = get('matches', matchId);
    const mentee = get('mentees', menteeUid);
    if (!verifiedPair(doc.id, mentorUid, menteeUid) || assignments.has(menteeUid)
      || !matchAgrees(match, doc.id, mentorUid, menteeUid) || match.decision !== 'selected'
      || mentee?.selectedMatchId !== matchId || mentee?.selectedMentorKey !== doc.id
      || !sameFirestoreValue(mentee?.selectedMentorRank, match.rank)
      || !sameTime(mentee?.selectedAt, assignedAt)) {
      hold(doc.ref.path, 'Assignment, legacy lock, selected match or exact selection time does not reconcile.');
      continue;
    }
    assignments.set(menteeUid, { matchId, mentorKey: doc.id });
    await stage(`users/${menteeUid}`, { matchId, mentorKey: doc.id }, true);

    for (const [collection, recipientUid] of [
      ['mentorSharedProfiles', mentorUid], ['menteeSharedMentorProfiles', menteeUid]
    ]) {
      const profile = get(collection, doc.id);
      if (!profile) continue;
      const fields = {
        email: profile.email, phone: profile.phone,
        matchReasonsEn: profile.matchReasonsEn ?? profile.matchReasons,
        matchReasonsHe: profile.matchReasonsHe ?? profile.matchReasons
      };
      const approved = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
      if (!Object.keys(approved).length) continue;
      if (!isApprovedProfile(profile, doc.data()) || !(profile.approvedAt instanceof Timestamp)
        || (collection === 'menteeSharedMentorProfiles' && profile.mentorUid !== mentorUid)) {
        hold(`${collection}/${doc.id}`, 'Restricted fields need verified consent and the exact current assignment.');
        continue;
      }
      await stage(`mentorAssignments/${doc.id}/disclosures/${recipientUid}`, {
        assignedAt, matchId, approvedAt: profile.approvedAt, ...approved
      });
    }
  }

  for (const doc of table('mentees')) {
    const previous = doc.data();
    if (['selectedMatchId', 'selectedMentorKey', 'selectedAt', 'selectedMentorRank']
      .some(field => Object.hasOwn(previous, field)) && !assignments.has(doc.id)) {
      hold(doc.ref.path, 'Legacy selection pointers have no reconciled assignment.');
    }
  }
  for (const doc of table('users')) {
    if (doc.get('selection') !== undefined && !sameFirestoreValue(doc.get('selection'), assignments.get(doc.id))) {
      hold(doc.ref.path, 'Canonical selection has no matching verified assignment.');
    }
  }
  for (const doc of table('matches')) {
    if (doc.get('decision') === 'selected' && assignments.get(doc.get('menteeUid'))?.matchId !== doc.id) {
      hold(doc.ref.path, 'Selected match has no verified assignment.');
    }
  }

  for (const doc of table('mentorInvitations')) {
    const job = doc.data();
    const assignment = get('mentorAssignments', job.mentorKey);
    const current = assignment?.invitationId === doc.id && assignment.menteeUid === job.menteeUid
      && sameTime(assignment.assignedAt, job.assignedAt);
    if (!historicalStates.includes(job.state) || (job.state === 'failed' && current)) {
      hold(doc.ref.path, 'Legacy job must be drained or reconciled before canonical dispatch.');
      continue;
    }
    const binding = get('mentorBindings', job.mentorKey);
    const recipientUid = job.state === 'sent' ? job.recipientUid ?? binding?.uid : undefined;
    if (job.state === 'sent' && (!(job.invitedAt instanceof Timestamp) || !job.messageId
      || !key(recipientUid) || !auth.has(recipientUid)
      || (!job.recipientUid && (job.reservedUid !== recipientUid
        || !email(job.recipient) || email(auth.get(recipientUid)?.email) !== email(job.recipient))))) {
      hold(doc.ref.path, 'Successful legacy receipt lacks verifiable recipient evidence.');
      continue;
    }
    await stage(`invitations/${doc.id}`, {
      kind: 'mentor', sourcePath: doc.ref.path, dispatchable: false,
      ...(recipientUid ? { recipientUid } : {}), history: JSON.stringify(encode(job))
    });
  }

  for (const doc of table('invitations')) {
    if (doc.get('dispatchable') === true && ['preparing', 'sending', 'uncertain'].includes(doc.get('state'))) {
      hold(doc.ref.path, 'Canonical worker must be paused and unresolved delivery reconciled.');
    }
  }

  const byPath = (a, b) => a.path.localeCompare(b.path);
  return {
    version: 1, target, rulesHash: rulesHash(), authHash: accountEvidence(accounts),
    sources: [...snapshots.values()].map(doc => ({ path: doc.ref.path, version: version(doc) })).sort(byPath),
    operations: operations.sort(byPath), holds: holds.sort(byPath)
  };
}

function portablePlan(plan) {
  return { ...plan, operations: plan.operations.map(op => ({ ...op, fields: encode(op.fields) })) };
}

function privateFile(file) {
  const stat = lstatSync(file);
  requireState(stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077),
    'Use owner-only regular files for cutover artifacts.');
  return readFileSync(file);
}

function checkBackup(directory, target, expected) {
  const bytes = privateFile(path.join(directory, 'manifest.json'));
  const manifest = JSON.parse(bytes);
  const started = Date.parse(manifest.startedAt);
  const finished = Date.parse(manifest.finishedAt);
  requireState(manifest.version === 1 && manifest.project === target && manifest.database === '(default)'
    && started <= finished && finished <= Date.now() && manifest.repositoryRulesSha256 === rulesHash(),
  'Backup target, time or rules hash differs.');
  const read = name => {
    const contents = privateFile(path.join(directory, name));
    requireState(digest(contents) === manifest.checksums[name], 'Backup checksum mismatch.');
    return JSON.parse(contents);
  };
  const { documents } = read('firestore.json');
  const accounts = read('auth-metadata.json');
  const versions = new Map(documents.map(doc => [doc.path, doc.updateTime]));
  requireState(versions.size === manifest.documents && documents.length === versions.size
    && accounts.length === manifest.accounts && accountEvidence(accounts) === expected.authHash
    && expected.sources.every(source => sameEncoded(source.version, versions.get(source.path) ?? null)),
  'Backup and cutover plan cover different source versions or Auth identities.');
  return { hash: digest(bytes), started };
}

function entriesFor(plan) {
  return plan.operations.map(op => ({ path: op.path, fields: op.lock ? ['selection'] : [] }));
}

function sameEncoded(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function reconcileTargets(snapshots, expected, receipt) {
  for (const [index, snapshot] of snapshots.entries()) {
    const op = expected.operations[index];
    const value = op.lock ? snapshot.get('selection') : snapshot.data();
    requireState(snapshot.exists && value !== undefined && sameEncoded(encode(value), op.fields)
      && snapshot.updateTime.isEqual(receipt.updateTime), 'A cutover target changed after apply. Review before rollback.');
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    live: { type: 'boolean' }, emulator: { type: 'boolean' },
    'dry-run': { type: 'boolean' }, apply: { type: 'boolean' }, reconcile: { type: 'boolean' },
    rollback: { type: 'boolean' }, plan: { type: 'string' }, backup: { type: 'string' },
    confirm: { type: 'string' }, 'workers-drained': { type: 'boolean' }, 'verified-rules-sha256': { type: 'string' }
  } });
  const verbs = ['dry-run', 'apply', 'reconcile', 'rollback'].filter(verb => values[verb]);
  requireState(Boolean(values.live) !== Boolean(values.emulator) && verbs.length === 1,
    'Choose --live or --emulator and exactly one operation.');
  const [verb] = verbs;
  const mutates = verb === 'apply' || verb === 'rollback';
  requireState(verb === 'dry-run' || values.plan, 'Use the original dry-run plan.');
  requireState(!mutates || (values.backup && values['workers-drained']),
    'Apply and rollback require the original backup and attestation that approvals are paused and workers are drained and stopped.');

  requireState(!values.live, 'The historical cutover planner and executor are emulator-only.');
  const { app, target } = initializeScriptFirebase({ live: values.live, requireFirestore: true, demoProject: 'demo-mentor-cutover' });
  try {
    requireState(!values.live || target === project, 'Unexpected production project.');
    const db = getFirestore(app);
    db.settings({ useBigInt: true });
    const auth = getAuth(app);

    if (verb === 'dry-run') {
      const accounts = await authInventory(auth);
      const plan = await db.runTransaction(tx => makePlan(db, tx, accounts, target), { readOnly: true });
      const body = json(portablePlan(plan));
      ensurePrivateDirectory(path.dirname(outputRoot));
      ensurePrivateDirectory(outputRoot);
      const directory = path.join(outputRoot, 'cutover');
      ensurePrivateDirectory(directory);
      const file = path.join(directory, `cutover-${digest(body)}.json`);
      writeOnce(file, body);
      requireState(digest(privateFile(file)) === digest(body), 'Existing cutover plan does not match its content hash.');
      console.log(`Plan: ${file} (${plan.operations.length} additions, ${plan.holds.length} holds). No database changes.`);
      if (plan.holds.length) process.exitCode = 2;
      return;
    }

    const bytes = privateFile(values.plan);
    const hash = digest(bytes);
    const expected = JSON.parse(bytes);
    requireState(path.basename(values.plan) === `cutover-${hash}.json` && expected.version === 1
      && expected.target === target && !expected.holds.length, 'Use a verified, unblocked cutover plan for this target.');
    const backup = mutates ? checkBackup(values.backup, target, expected) : null;
    if (mutates) {
      requireState(values.confirm === `${verb}:${hash}`, 'Confirmation must match the operation and plan hash.');
      requireState(!values.live || values['verified-rules-sha256'] === rulesHash(),
        'Verify the deployed rules and attest their hash.');
    }
    const marker = db.doc(`architectureMigrationJournal/${hash}`);
    const verifyApplies = snap => requireState(snap.get('planHash') === hash
      && (!backup || snap.get('backupHash') === backup.hash)
      && sameEncoded(snap.get('entries'), entriesFor(expected)), 'Cutover journal does not match the approved artifacts.');

    if (verb === 'apply') {
      const accounts = await authInventory(auth);
      await db.runTransaction(async tx => {
        const receipt = await tx.get(marker);
        if (receipt.exists) {
          verifyApplies(receipt);
          requireState(receipt.get('state') === 'applied', 'This plan has been rolled back. Generate a fresh plan.');
          const snapshots = expected.operations.length
            ? await tx.getAll(...expected.operations.map(op => db.doc(op.path))) : [];
          reconcileTargets(snapshots, expected, receipt);
          return;
        }
        requireState(Date.now() - backup.started <= 2 * 60 * 60 * 1000, 'Capture a fresh backup.');
        const actual = await makePlan(db, tx, accounts, target);
        requireState(digest(json(portablePlan(actual))) === hash, 'Source or target drift. Generate a new dry run.');
        requireState(actual.operations.length < 450, 'Cutover exceeds the atomic write limit.');
        for (const op of actual.operations) {
          if (op.lock) tx.update(db.doc(op.path), { selection: op.fields });
          else tx.create(db.doc(op.path), op.fields);
        }
        tx.create(marker, { planHash: hash, backupHash: backup.hash, state: 'applied', entries: entriesFor(expected) });
      });
      console.log('Cutover reconciled. No Auth changes or invitation sends.');
      return;
    }

    if (verb === 'rollback') {
      // Approval and worker pause also covers this preflight, which cannot list
      // descendants transactionally. Refuse to orphan anything added later.
      for (const op of expected.operations.filter(op => !op.lock)) {
        requireState(!(await db.doc(op.path).listCollections()).length,
          'A cutover-created document has descendants. Review before rollback.');
      }
    }
    if (verb === 'reconcile') {
      requireState(accountEvidence(await authInventory(auth)) === expected.authHash,
        'Auth identity evidence changed since planning. Review the difference.');
    }
    const sourceChanges = await db.runTransaction(async tx => {
      const receipt = await tx.get(marker);
      verifyApplies(receipt);
      if (verb === 'rollback' && receipt.get('state') === 'rolled-back') return;
      requireState(receipt.get('state') === 'applied', 'No applied cutover receipt.');
      const snapshots = expected.operations.length
        ? await tx.getAll(...expected.operations.map(op => db.doc(op.path))) : [];
      reconcileTargets(snapshots, expected, receipt);
      if (verb === 'reconcile') {
        const targets = new Set(expected.operations.map(op => op.path));
        const untouched = expected.sources.filter(source => !targets.has(source.path));
        const current = untouched.length ? await tx.getAll(...untouched.map(source => db.doc(source.path))) : [];
        return current.filter((snapshot, index) => !sameEncoded(version(snapshot), untouched[index].version)).length;
      }
      if (verb === 'rollback') {
        // Recheck the Firestore part of the invitation gate, even if a legacy
        // worker ignored the externally attested pause.
        for (const collection of ['invitations', 'mentorInvitations']) {
          const jobs = await tx.get(db.collection(collection).where('state', 'in', ['preparing', 'sending', 'uncertain']));
          requireState(jobs.empty, 'Reconcile in-flight or ambiguous dispatches before rollback.');
        }
        for (const [index, snapshot] of snapshots.entries()) {
          if (expected.operations[index].lock) tx.update(snapshot.ref, { selection: FieldValue.delete() });
          else tx.delete(snapshot.ref);
        }
        tx.update(marker, { state: 'rolled-back' });
      }
    }, verb === 'reconcile' ? { readOnly: true } : undefined);
    console.log(verb === 'reconcile'
      ? `Cutover targets, receipt and Auth identities reconcile. ${sourceChanges} non-target source versions changed since the plan.`
      : 'Cutover additions rolled back.');
    if (verb === 'reconcile' && sourceChanges) process.exitCode = 2;
  } finally {
    await deleteApp(app);
  }
}

main().catch(error => {
  console.error('Cutover stopped:', error.code ?? error.message);
  process.exitCode = 1;
});
