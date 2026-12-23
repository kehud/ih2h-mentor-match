import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { digest, initializeScriptFirebase } from './firebase-script-utils.mjs';
import { authInventory, encode, sameFirestoreValue } from './migration-recovery.mjs';
import { sharedProfileParity } from './shared-profile-parity.mjs';

const collections = ['mentorSharedProfiles', 'menteeSharedMentorProfiles', 'mentorBindings', 'mentorInvitations', 'mentees', 'mentors', 'matches'];
const aliases = ['menteeId', 'mentorId'];
const blocked = new Map([
  ['mentorSharedProfiles', 'Keep the historical projection until V3 view, profile, approval and deployed-consumer parity is signed off.'],
  ['menteeSharedMentorProfiles', 'Keep the historical projection until V3 view, profile, approval and deployed-consumer parity is signed off.'],
  ['mentorInvitations', 'Resend authorization and dispatch still require original receipts and the legacy dispatch gate.']
]);
const { values } = parseArgs({ options: {
  live: { type: 'boolean' }, emulator: { type: 'boolean' }, audit: { type: 'boolean' },
  'dry-run': { type: 'boolean' }, apply: { type: 'boolean' }, scope: { type: 'string' },
  backup: { type: 'string' }, confirm: { type: 'string' }, 'writers-paused': { type: 'boolean' },
  'consumers-retired': { type: 'boolean' }, 'archive-historical': { type: 'boolean' }
} });
function requireState(condition, message) {
  if (!condition) throw new Error(message);
}
requireState(Boolean(values.live) !== Boolean(values.emulator)
  && [values.audit, values['dry-run'], values.apply].filter(Boolean).length === 1
  && (values.audit ? !values.scope && !values.backup : collections.includes(values.scope) && values.backup)
  && (values.apply ? values['writers-paused'] && values['consumers-retired']
    && /^[a-f0-9]{64}$/.test(values.confirm ?? '') : values.confirm === undefined),
'Choose --live or --emulator and --audit, or use --dry-run/--apply with --scope and --backup. Apply requires --confirm, --writers-paused and --consumers-retired.');

function privateFile(filename) {
  const stat = lstatSync(filename);
  requireState(stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077), 'Use owner-only backup files.');
  return readFileSync(filename);
}
function verifyBackup(directory, target) {
  const bytes = privateFile(path.join(directory, 'manifest.json'));
  const manifest = JSON.parse(bytes);
  const started = Date.parse(manifest.startedAt);
  const finished = Date.parse(manifest.finishedAt);
  requireState(manifest.version === 1 && manifest.project === target && manifest.database === '(default)'
    && started <= finished && finished <= Date.now() && Date.now() - started < 7_200_000, 'A matching fresh backup is required.');
  const read = name => {
    const data = privateFile(path.join(directory, name));
    requireState(digest(data) === manifest.checksums?.[name], 'Backup checksum mismatch.');
    return JSON.parse(data);
  };
  const { documents, missingParents } = read('firestore.json');
  const accounts = read('auth-metadata.json');
  const paths = new Map(documents.map(doc => [doc.path, doc]));
  const uids = new Map(accounts.map(account => [account.uid, account]));
  requireState(paths.size === documents.length && paths.size === manifest.documents
    && uids.size === accounts.length && uids.size === manifest.accounts && Array.isArray(missingParents),
  'Backup manifest counts or descendant inventory do not reconcile.');
  return { hash: digest(bytes), paths, uids, missingParents };
}

const same = (left, right) => left !== undefined && right !== undefined && sameFirestoreValue(left, right);
const norm = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const authEvidence = account => account ? { uid: account.uid, email: account.email ?? null,
  createdAt: account.metadata.creationTime ?? null, disabled: account.disabled,
  providers: account.providers.map(provider => provider.providerId).sort() } : null;

async function inspect(db, tx, accounts, backup, target) {
  const names = [...collections, 'users', 'menteeProfiles', 'mentorProfiles', 'mentorAssignments', 'invitations'];
  const snapshots = await Promise.all(names.map(name => tx.get(db.collection(name))));
  const tables = new Map(names.map((name, index) => [name, snapshots[index].docs]));
  const byPath = new Map(snapshots.flatMap(snapshot => snapshot.docs.map(doc => [doc.ref.path, doc])));
  const get = (name, id) => typeof id === 'string' ? byPath.get(name + '/' + id) : undefined;
  const holds = [];
  const operations = [];
  const counts = {};
  const historical = [];
  const evidence = new Map();
  const hold = (scope, doc, issue) => holds.push({ scope, ...(doc ? { record: digest(doc.ref.path) } : {}), issue });
  function checkBackup(scope, source, doc) {
    if (!doc) return;
    const version = encode(doc.updateTime);
    evidence.set(doc.ref.path, version);
    if (backup && (JSON.stringify(backup.paths.get(doc.ref.path)?.updateTime) !== JSON.stringify(version)
      || JSON.stringify(backup.paths.get(doc.ref.path)?.data) !== JSON.stringify(encode(doc.data())))) {
      hold(scope, source, 'Document differs from the verified backup.');
    }
  }
  function linked(scope, source, uid, role) {
    const user = get('users', uid);
    const account = accounts.get(uid);
    const email = norm(user?.get('email'));
    if (!user || user.get('role') !== role || !email || email !== norm(account?.email)) {
      hold(scope, source, 'Canonical user or Auth identity is missing or conflicting.');
    }
    if (backup && !sameFirestoreValue(authEvidence(account), authEvidence(backup.uids.get(uid)))) {
      hold(scope, source, 'Auth identity differs from the backup.');
    }
    if (typeof uid === 'string') evidence.set('auth/' + uid, authEvidence(account));
    checkBackup(scope, source, user);
    return user;
  }
  for (const scope of collections.filter(name => !values.scope || values.scope === name)) {
    const docs = tables.get(scope).filter(doc => scope !== 'matches' || aliases.some(field => doc.get(field) !== undefined));
    counts[scope] = { documents: docs.length, fields: {} };
    if (blocked.has(scope) && docs.length) hold(scope, undefined, blocked.get(scope));
    if (scope === 'matches') {
      for (const match of tables.get('matches')) {
        const mentee = get('users', match.get('menteeUid'));
        const mentor = get('users', match.get('mentorUid'));
        if (mentee?.get('role') !== 'mentee' || mentor?.get('role') !== 'mentor'
          || mentor.get('mentorKey') !== match.get('mentorKey')) {
          hold(scope, match, 'Match lacks verified canonical ownership. Reconcile before running the canonical importer.');
        }
      }
    }
    if (scope !== 'matches') {
      const listed = await db.collection(scope).listDocuments();
      const paths = new Set(docs.map(doc => doc.ref.path));
      for (const ref of listed) {
        if (!paths.has(ref.path) || (await ref.listCollections()).length) {
          hold(scope, undefined, 'Missing parent, descendant, or concurrent directory change requires review.');
          break;
        }
      }
      if (backup && ([...backup.paths.keys()].filter(name => name.startsWith(scope + '/')).some(name => !paths.has(name))
        || backup.missingParents.some(name => name.startsWith(scope + '/')))) {
        hold(scope, undefined, 'Current document paths or descendants differ from the backup.');
      }
    }
    for (const doc of docs) {
      checkBackup(scope, doc, doc);
      for (const field of scope === 'matches' ? aliases.filter(field => doc.get(field) !== undefined) : Object.keys(doc.data())) {
        const name = /^[a-zA-Z]\w*$/.test(field) ? field : '#' + digest(field);
        counts[scope].fields[name] = (counts[scope].fields[name] ?? 0) + 1;
      }
      if (scope === 'mentorBindings') {
        const user = linked(scope, doc, doc.get('uid'), 'mentor');
        const owners = tables.get('users').filter(candidate => candidate.get('role') === 'mentor' && candidate.get('mentorKey') === doc.id);
        if (user?.get('mentorKey') !== doc.id || owners.length !== 1 || owners[0].id !== user?.id
          || Object.keys(doc.data()).some(field => field !== 'uid')) hold(scope, doc, 'Binding differs from the canonical owner or has unique fields.');
        operations.push({ doc });
      } else if (scope === 'mentees') {
        const user = linked(scope, doc, doc.id, 'mentee');
        const profile = get('menteeProfiles', doc.id);
        const selection = user?.get('selection');
        const match = get('matches', selection?.matchId);
        const assignment = get('mentorAssignments', selection?.mentorKey);
        for (const targetDoc of [profile, match, assignment]) checkBackup(scope, doc, targetDoc);
        const mapped = new Map([
          ...['email', 'status', 'createdAt', 'firstSelectionAt', 'feedbackActionCount'].map(field => [field, user?.get(field)]),
          ...['firstName', 'lastName', 'displayName', 'cohort'].map(field => [field, profile?.get(field)]),
          ['selectedMatchId', selection?.matchId], ['selectedMentorKey', selection?.mentorKey],
          ['selectedMentorRank', match?.get('rank')], ['selectedAt', assignment?.get('assignedAt')]
        ]);
        if (profile?.get('uid') !== doc.id || [...Object.entries(doc.data())].some(([field, value]) => !same(value, mapped.get(field)))
          || (selection && (match?.get('menteeUid') !== doc.id || match?.get('decision') !== 'selected'
            || match?.get('mentorKey') !== selection.mentorKey || assignment?.get('menteeUid') !== doc.id
            || assignment?.get('matchId') !== selection.matchId))) {
          hold(scope, doc, 'Legacy fields or selection evidence need individual reconciliation.');
        }
        operations.push({ doc });
      } else if (scope === 'matches') {
        const mentee = linked(scope, doc, doc.get('menteeUid'), 'mentee');
        const mentor = linked(scope, doc, doc.get('mentorUid'), 'mentor');
        const fields = aliases.filter(field => doc.get(field) !== undefined);
        const key = doc.get('mentorKey');
        if ((fields.includes('menteeId') && doc.get('menteeId') !== mentee?.id)
          || mentor?.get('mentorKey') !== key) hold(scope, doc, 'Alias differs from the canonical pair.');
        const selection = mentee?.get('selection');
        const assignment = get('mentorAssignments', key);
        if (doc.get('decision') === 'selected' || selection?.matchId === doc.id || assignment?.get('matchId') === doc.id) {
          checkBackup(scope, doc, assignment);
          if (doc.get('decision') !== 'selected' || selection?.matchId !== doc.id || selection.mentorKey !== key
            || assignment?.get('matchId') !== doc.id || assignment.get('menteeUid') !== mentee?.id
            || assignment.get('mentorUid') !== mentor?.id) {
            hold(scope, doc, 'Selected match, canonical lock and assignment do not agree.');
          }
        }
        if (fields.includes('mentorId') && doc.get('mentorId') !== mentor?.id) {
          const alias = doc.get('mentorId');
          const oldMentor = get('mentors', alias);
          const sameAlias = tables.get('matches').filter(candidate => candidate.get('mentorId') === alias);
          const collision = tables.get('users').some(user => user.id === alias || user.get('mentorKey') === alias);
          const owners = tables.get('users').filter(user => user.get('role') === 'mentor' && user.get('mentorKey') === key);
          checkBackup(scope, doc, oldMentor);
          if (!oldMentor || collision || owners.length !== 1 || owners[0].id !== mentor?.id
            || sameAlias.some(candidate => candidate.get('mentorUid') !== mentor?.id || candidate.get('mentorKey') !== key)) {
            hold(scope, doc, 'Historical mentor alias lacks a unique, non-conflicting canonical pairing.');
          } else {
            historical.push({ scope, record: digest(doc.ref.path), issue: 'Original match retains the historical alias in its archive.' });
            if (!values['archive-historical']) hold(scope, doc, 'Review and acknowledge the historical alias archive.');
          }
        }
        operations.push({ doc, fields });
      } else if (scope === 'mentors') {
        if (Object.keys(doc.data()).length !== 1 || typeof doc.get('status') !== 'string') {
          hold(scope, doc, 'Historical mentor has fields outside the reviewed status-only shape.');
        } else {
          historical.push({ scope, record: digest(doc.ref.path), issue: 'Legacy status is preserved in the archive.' });
          if (!values['archive-historical']) hold(scope, doc, 'Review and acknowledge the historical status archive.');
        }
        if (tables.get('matches').some(match => match.get('mentorId') === doc.id)) {
          hold(scope, doc, 'A match still references this historical mentor. Retire verified match aliases first.');
        }
        operations.push({ doc });
      } else if (scope === 'mentorSharedProfiles' || scope === 'menteeSharedMentorProfiles') {
        const mentorFacing = scope === 'mentorSharedProfiles';
        const assignmentDoc = get('mentorAssignments', doc.id);
        const assignment = assignmentDoc?.data();
        const recipient = mentorFacing ? assignment?.mentorUid : assignment?.menteeUid;
        const subject = mentorFacing ? assignment?.menteeUid : assignment?.mentorUid;
        const disclosure = typeof recipient === 'string' && recipient && !recipient.includes('/')
          ? (await tx.get(assignmentDoc.ref.collection('disclosures').doc(recipient))).data() : undefined;
        const matchDoc = get('matches', assignment?.matchId);
        const view = matchDoc ? (await tx.get(matchDoc.ref.collection(mentorFacing ? 'mentorView' : 'menteeView')
          .doc('details'))).data() : undefined;
        const parity = sharedProfileParity({ v3: true, view, mentorFacing, mentorKey: doc.id, legacy: doc.data(), assignment,
          mentor: get('users', assignment?.mentorUid)?.data(), mentee: get('users', assignment?.menteeUid)?.data(),
          profile: get(mentorFacing ? 'menteeProfiles' : 'mentorProfiles', subject)?.data(),
          match: get('matches', assignment?.matchId)?.data(), disclosure });
        for (const finding of parity) holds.push({ scope, record: digest(doc.ref.path), ...finding });
      } else if (scope === 'mentorInvitations') {
        const copy = get('invitations', doc.id);
        if (copy?.get('dispatchable') !== false || copy?.get('sourcePath') !== doc.ref.path
          || copy?.get('history') !== JSON.stringify(encode(doc.data()))) {
          hold(scope, doc, 'Canonical history is missing or differs from the original receipt.');
        }
      }
    }
  }
  if (operations.length > 400) hold(values.scope, undefined, 'Scope exceeds the atomic cleanup limit.');
  const confirmation = digest(JSON.stringify({ target, scope: values.scope, backup: backup?.hash,
    archiveHistorical: Boolean(values['archive-historical']),
    evidence: [...evidence].sort(([left], [right]) => left.localeCompare(right)) }));
  return { operations, report: { target, counts, holds, historical,
    ...(backup && !holds.length && !blocked.has(values.scope) ? { confirmation } : {}) } };
}

const { app, target } = initializeScriptFirebase({ live: values.live, requireFirestore: true, demoProject: 'demo-legacy-retirement' });
try {
  requireState(!values.live || target === 'mentor-mentee-mvp', 'Unexpected live project.');
  const db = getFirestore(app);
  db.settings({ useBigInt: true });
  const backup = values.backup ? verifyBackup(values.backup, target) : undefined;
  const accounts = new Map((await authInventory(getAuth(app))).map(account => [account.uid, account]));
  const report = await db.runTransaction(async tx => {
    const result = await inspect(db, tx, accounts, backup, target);
    if (values.apply) {
      requireState(result.report.confirmation === values.confirm && !result.report.holds.length, 'Cleanup blocked. Review a fresh zero-hold preview.');
      for (const { doc, fields } of result.operations) {
        if (fields) tx.update(doc.ref, Object.fromEntries(fields.map(field => [field, FieldValue.delete()])));
        else tx.delete(doc.ref);
      }
    }
    return { ...result.report, mode: values.apply ? 'apply' : values.audit ? 'audit' : 'dry-run' };
  }, { readOnly: !values.apply });
  console.log(JSON.stringify(report, null, 2));
  if (report.holds.length) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await deleteApp(app);
}
