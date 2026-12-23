import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { digest, initializeScriptFirebase, mentorIdentityCompatible } from './firebase-script-utils.mjs';
import { authInventory, encode, sameFirestoreValue } from './migration-recovery.mjs';

const { values } = parseArgs({ options: {
  live: { type: 'boolean' }, emulator: { type: 'boolean' }, audit: { type: 'boolean' },
  'dry-run': { type: 'boolean' }, apply: { type: 'boolean' }, backup: { type: 'string' },
  confirm: { type: 'string' }, 'writers-paused': { type: 'boolean' },
  'consumers-retired': { type: 'boolean' }
} });
function requireState(condition, message) {
  if (!condition) throw new Error(message);
}
requireState(Boolean(values.live) !== Boolean(values.emulator)
  && [values.audit, values['dry-run'], values.apply].filter(Boolean).length === 1
  && (values.audit ? !values.backup : Boolean(values.backup))
  && (values.apply ? /^[a-f0-9]{64}$/.test(values.confirm ?? '')
    && values['writers-paused'] && values['consumers-retired'] : values.confirm === undefined),
'Choose --live or --emulator and exactly one of --audit, --dry-run, or --apply. Cleanup needs --backup. Apply also needs --confirm, --writers-paused, and --consumers-retired.');

function privateFile(filename) {
  const stat = lstatSync(filename);
  requireState(stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077), 'Use owner-only backup files.');
  return readFileSync(filename);
}
const identity = account => account && ({
  uid: account.uid, email: account.email ?? null, disabled: account.disabled,
  providers: account.providers.map(provider => provider.providerId).sort(),
  createdAt: account.metadata.creationTime ?? null, tenantId: account.tenantId ?? null
});
function verifyBackup(directory, target) {
  const bytes = privateFile(path.join(directory, 'manifest.json'));
  const manifest = JSON.parse(bytes);
  const started = Date.parse(manifest.startedAt);
  const finished = Date.parse(manifest.finishedAt);
  requireState(manifest.version === 1 && manifest.project === target && manifest.database === '(default)'
    && started <= finished && finished <= Date.now() && Date.now() - started < 2 * 60 * 60 * 1000,
  'Use a matching backup started less than two hours ago.');
  const read = name => {
    const content = privateFile(path.join(directory, name));
    requireState(digest(content) === manifest.checksums?.[name], 'Backup checksum mismatch.');
    return JSON.parse(content);
  };
  const { documents } = read('firestore.json');
  const accounts = read('auth-metadata.json');
  const paths = new Map(documents.map(doc => [doc.path, doc]));
  const uids = new Map(accounts.map(account => [account.uid, account]));
  requireState(documents.length === paths.size && paths.size === manifest.documents
    && accounts.length === uids.size && uids.size === manifest.accounts, 'Backup counts do not reconcile.');
  return { hash: digest(bytes), paths, uids };
}

async function inspect(db, tx, accounts, backup, target) {
  const directory = db.collection('adminMentors');
  const [legacy, users, profiles, listed] = await Promise.all([
    tx.get(directory), tx.get(db.collection('users')), tx.get(db.collection('mentorProfiles')), directory.listDocuments()
  ]);
  const profilesByUid = new Map(profiles.docs.map(doc => [doc.id, doc]));
  const owners = new Map();
  for (const user of users.docs) {
    if (user.get('role') !== 'mentor') continue;
    const key = user.get('mentorKey');
    owners.set(key, [...(owners.get(key) ?? []), user]);
  }
  const holds = [];
  const fields = {};
  const legacyIds = new Set(legacy.docs.map(doc => doc.id));
  const hold = (ref, issue, field) => holds.push({ record: digest(ref.path), issue, ...(field ? { field } : {}) });
  for (const ref of listed) {
    if ((await ref.listCollections()).length) hold(ref, 'Descendants require separate inventory and disposition');
    if (!legacyIds.has(ref.id)) hold(ref, 'Missing parent or directory changed during inspection');
  }
  const evidence = [];
  for (const source of legacy.docs) {
    for (const field of Object.keys(source.data())) {
      // Unknown field names can carry private data. Report a stable identifier only.
      const label = ['mentorEmail', 'mentorFullName'].includes(field) ? field : '#' + digest(field);
      fields[label] = (fields[label] ?? 0) + 1;
      if (field !== 'mentorEmail' && field !== 'mentorFullName') hold(source.ref, 'Unmapped legacy field', label);
    }
    const candidates = owners.get(source.id) ?? [];
    const [user] = candidates;
    const profile = profilesByUid.get(user?.id);
    const account = accounts.get(user?.id);
    if (candidates.length !== 1 || !account || typeof user.get('email') !== 'string'
      || !mentorIdentityCompatible(account, user.get('email'))) {
      hold(source.ref, 'Missing or conflicting canonical mentor and Auth mapping');
    }
    if (!profile?.exists || profile.get('uid') !== user?.id
      || typeof profile.get('displayName') !== 'string' || !profile.get('displayName').trim()) {
      hold(source.ref, 'Missing canonical display name or profile UID', 'mentorFullName');
    }
    for (const [field, canonical] of [
      ['mentorEmail', user?.get('email')], ['mentorFullName', profile?.get('displayName')]
    ]) {
      const prior = source.get(field);
      if (prior !== undefined && (typeof prior !== 'string' || prior !== canonical)) {
        hold(source.ref, 'Legacy value differs from its canonical field', field);
      }
    }
    if (backup) {
      for (const doc of [source, user, profile].filter(Boolean)) {
        const before = backup.paths.get(doc.ref.path);
        if (!before || JSON.stringify(before.updateTime) !== JSON.stringify(encode(doc.updateTime))
          || JSON.stringify(before.data) !== JSON.stringify(encode(doc.data()))) {
          hold(source.ref, 'Directory or canonical document differs from the backup');
        }
      }
      if (!sameFirestoreValue(identity(backup.uids.get(user?.id)), identity(account))) {
        hold(source.ref, 'Auth identity differs from the backup');
      }
    }
    evidence.push([source.ref.path, encode(source.updateTime), user?.ref.path ?? null,
      user ? encode(user.updateTime) : null, profile ? encode(profile.updateTime) : null, identity(account) ?? null]);
  }
  if (backup) {
    const backedUp = [...backup.paths.keys()].filter(name => name.startsWith('adminMentors/'));
    if (backedUp.length !== legacy.size || backedUp.some(name => !legacyIds.has(name.slice('adminMentors/'.length)))) {
      holds.push({ issue: 'Current directory paths differ from the backup' });
    }
  }
  const confirmation = digest(JSON.stringify({ target, backup: backup?.hash ?? null, evidence, holds }));
  return { documents: legacy.docs, report: { target, directoryDocuments: legacy.size, fields, holds,
    ...(backup && !holds.length ? { confirmation } : {}) } };
}

const { app, target } = initializeScriptFirebase({ live: values.live, requireFirestore: true,
  demoProject: 'demo-admin-mentor-retirement' });
try {
  requireState(!values.live || target === 'mentor-mentee-mvp', 'Unexpected live project.');
  const db = getFirestore(app);
  db.settings({ useBigInt: true });
  const backup = values.backup ? verifyBackup(values.backup, target) : undefined;
  const accounts = new Map((await authInventory(getAuth(app))).map(account => [account.uid, account]));
  const report = await db.runTransaction(async tx => {
    const result = await inspect(db, tx, accounts, backup, target);
    if (values.apply) {
      requireState(!result.report.holds.length && result.report.confirmation === values.confirm
        && result.documents.length <= 400, 'Cleanup blocked by holds, changed evidence, or the atomic write limit.');
      for (const doc of result.documents) tx.delete(doc.ref);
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
