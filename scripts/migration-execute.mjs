import { lstatSync, mkdirSync, readFileSync, rmdirSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldPath, FieldValue, getFirestore } from 'firebase-admin/firestore';
import {
  digest, ensurePrivateDirectory, findUser, initializeScriptFirebase, privatePath,
  mentorIdentityCompatible, provisionAccount, reserveProvisioning, writeOnce
} from './firebase-script-utils.mjs';
import { authInventory, cohort, encode, inventoryCollections, outputRoot, plan, project, sameFirestoreValue } from './migration-recovery.mjs';
import { readMigrationWorkbook } from './migration-workbook-v2.mjs';

const maxBackupAge = 2 * 60 * 60 * 1000;
const maxFirestoreWrites = 450;
const rulesHash = () => digest(readFileSync(new URL('../firestore.rules', import.meta.url)));
const json = value => JSON.stringify(value, null, 2) + '\n';
const equal = isDeepStrictEqual;
const isMap = value => value && Object.getPrototypeOf(value) === Object.prototype;

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function privateFile(file) {
  const stat = lstatSync(file);
  requireCondition(stat.isFile() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0,
    'Use owner-only regular files for migration artifacts.');
  return readFileSync(file);
}

function verifyArtifacts(values, target) {
  const planBytes = privateFile(values.plan);
  const planHash = digest(planBytes);
  const report = JSON.parse(planBytes);
  requireCondition(path.basename(values.plan) === `plan-${planHash}.json`
    && report.project === target && report.version === 5 && !report.reviewRequired
    && !report.issues.length && !report.holds.length && !report.timestampAmbiguities.length,
  'Use a current, unblocked version 5 plan with its original content-addressed filename.');

  ensurePrivateDirectory(values.backup);
  const manifestBytes = privateFile(path.join(values.backup, 'manifest.json'));
  const manifest = JSON.parse(manifestBytes);
  requireCondition(manifest.version === 1 && manifest.project === target && manifest.database === '(default)',
    'Backup project or format does not match.');
  const finished = Date.parse(manifest.finishedAt);
  if (values.apply) {
    const started = Date.parse(manifest.startedAt);
    requireCondition(started <= finished && finished <= Date.now() && Date.now() - started <= maxBackupAge,
      'Apply and resume require a backup started in the last two hours.');
    requireCondition(manifest.repositoryRulesSha256 === rulesHash()
      && (!values.live || values['verified-rules-sha256'] === rulesHash()), 'Verify the deployed compatibility rules and attest their SHA-256.');
  }
  const readBackup = name => {
    const bytes = privateFile(path.join(values.backup, name));
    requireCondition(digest(bytes) === manifest.checksums[name], 'Backup checksum mismatch.');
    return JSON.parse(bytes);
  };
  const { documents } = readBackup('firestore.json');
  const accounts = readBackup('auth-metadata.json');
  const before = new Map(documents.map(doc => [doc.path, doc]));
  requireCondition(before.size === manifest.documents && documents.length === before.size
    && accounts.length === manifest.accounts, 'Backup inventory counts differ.');
  const versions = new Map(report.sourceVersions.map(item => [item.path, item.updateTime]));
  const relevant = documents.filter(item => {
    const [collection, , nested] = item.path.split('/');
    return !nested && inventoryCollections.includes(collection);
  });
  requireCondition(relevant.length === versions.size && relevant.every(item => equal(item.updateTime, versions.get(item.path))),
    'Backup and approved plan cover different Firestore versions.');
  return { report, planHash, before, accounts, backupHash: digest(manifestBytes) };
}

function orderedOperations(operations) {
  const remaining = new Map(operations.map(op => [op.id, op]));
  requireCondition(remaining.size === operations.length, 'Duplicate migration operation IDs.');
  const ordered = new Map();
  while (remaining.size) {
    const ready = [...remaining.values()].filter(op => op.dependsOn.every(id => ordered.has(id)));
    requireCondition(ready.length, 'Missing or cyclic operation dependencies.');
    for (const op of ready) {
      ordered.set(op.id, op);
      remaining.delete(op.id);
    }
  }
  return [...ordered.values()];
}

function resolveOperation(op, reservations) {
  const resolveUid = id => {
    const uid = reservations.get(id)?.uid;
    requireCondition(uid, 'Missing Auth UID reservation.');
    return uid;
  };
  const resolve = value => {
    if (Array.isArray(value)) return value.map(resolve);
    if (!isMap(value)) return value;
    if (Object.keys(value).length === 1 && Object.hasOwn(value, 'uidFrom')) return resolveUid(value.uidFrom);
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolve(item)]));
  };
  const target = op.path.replace(/\{uidFrom:([^{}]+)\}/g, (_, id) => resolveUid(id));
  const fields = resolve(op.fields);
  if (op.action === 'copy-history-create-only') fields.history = JSON.stringify(op.fields.history);
  return { ...op, path: target, fields };
}

function fillFields(before, desired, nested) {
  const result = { ...before };
  for (const [key, value] of Object.entries(desired)) {
    if (!Object.hasOwn(result, key)) result[key] = value;
    else if (nested && isMap(result[key]) && isMap(value)) result[key] = fillFields(result[key], value, true);
    else requireCondition(sameFirestoreValue(result[key], value), 'Existing target field conflicts with the plan.');
  }
  return result;
}

function proposeDocument(op, current) {
  const fields = op.fields;
  switch (op.action) {
    case 'ensure-fields':
    case 'patch-missing':
      return fillFields(current ?? {}, fields, false);
    case 'stage-private-fields':
      requireCondition(fields.cohort === cohort, 'Workbook enrichment must belong to cohort ט.');
      return fillFields(current ?? {}, fields, true);
    case 'fill-verified-blank': {
      const expected = op.expectedField;
      requireCondition(current && Object.hasOwn(current, 'cohort') === expected.present
        && (!expected.present || equal(current.cohort, expected.value))
        && fields.cohort === cohort, 'Cohort precondition changed.');
      return { ...current, cohort: fields.cohort };
    }
    case 'copy-history-create-only':
      requireCondition(!current && fields.dispatchable === false, 'Invitation history target is occupied.');
      return fields;
    default: throw new Error('Unsupported migration action.');
  }
}

function stableAccount(account) {
  // Sign-ins and refreshes can change activity metadata without changing identity.
  return JSON.parse(JSON.stringify({ ...account, metadata: { creationTime: account.metadata.creationTime } }));
}

async function verifyAuthBaseline(auth, accounts, reservations, requireProvisioned) {
  const existing = new Map((await authInventory(auth)).map(account => [account.uid, account]));
  for (const before of accounts) {
    const current = existing.get(before.uid);
    requireCondition(current && equal(stableAccount(current), stableAccount(before)), 'Existing Auth identity changed.');
    existing.delete(before.uid);
  }
  for (const reservation of reservations.values()) {
    const account = existing.get(reservation.uid);
    requireCondition(!requireProvisioned || account, 'A planned mentor Auth account is missing.');
    if (!account) continue;
    requireCondition(mentorIdentityCompatible(account, reservation.email), 'Reserved Auth account is incompatible.');
    existing.delete(reservation.uid);
  }
  requireCondition(!existing.size, 'Unexpected Auth account drift.');
}

function changedLeaves(before, after, prefix = []) {
  return Object.entries(after).flatMap(([key, value]) => {
    const field = [...prefix, key];
    if (!Object.hasOwn(before, key)) return [{ field, value }];
    if (isMap(before[key]) && isMap(value)) return changedLeaves(before[key], value, field);
    return sameFirestoreValue(before[key], value) ? [] : [{ field, value }];
  });
}

function updateLeaves(tx, ref, leaves) {
  const [field, value, ...rest] = leaves.flatMap(item => [new FieldPath(...item.field), item.value]);
  tx.update(ref, field, value, ...rest);
}

function rollbackLeaves(prior, fields) {
  return fields.map(segments => {
    const field = segments.split('.');
    // The only planned replacement of a preexisting value is a verified blank cohort.
    let value = prior.data;
    for (const segment of field) value = value?.type === 'map' ? value.fields[segment] : undefined;
    requireCondition(value === undefined || value === null || typeof value === 'string',
      'Rollback encountered an unplanned prior value.');
    return { field, value: value === undefined ? FieldValue.delete() : value };
  });
}

async function firestoreChanges(db, operations, artifact, marker, commit) {
  requireCondition(operations.length < maxFirestoreWrites, 'Plan exceeds the single-transaction safety limit.');
  const targets = new Set(operations.map(op => op.path));
  requireCondition(targets.size === operations.length, 'Overlapping Firestore targets require plan review.');
  return db.runTransaction(async tx => {
    const [journal, ...collections] = await Promise.all([
      tx.get(marker), ...inventoryCollections.map(name => tx.get(db.collection(name)))
    ]);
    requireCondition(!journal.exists, 'Migration journal already exists. Rerun to reconcile.');
    const byPath = new Map(collections.flatMap(collection => collection.docs.map(doc => [doc.ref.path, doc])));
    requireCondition(byPath.size === artifact.report.sourceVersions.length, 'Firestore inventory size changed.');
    for (const { path, updateTime } of artifact.report.sourceVersions) {
      const doc = byPath.get(path);
      requireCondition(doc && equal(encode(doc.updateTime), updateTime), 'Planned live Firestore state drifted.');
    }
    const changes = [];
    for (const op of operations) {
      const current = byPath.get(op.path);
      requireCondition(Boolean(current) === Boolean(op.target.updateTime)
        && (!current || equal(encode(current.updateTime), op.target.updateTime)), 'Migration target version changed.');
      const data = proposeDocument(op, current?.data());
      const leaves = current ? changedLeaves(current.data(), data) : [];
      if (!current || leaves.length) changes.push({ op, current, data, leaves });
    }
    if (!commit) return;
    // The atomic marker ties every intended change to the same Firestore commit.
    for (const { op, current, data, leaves } of changes) {
      if (current) updateLeaves(tx, current.ref, leaves);
      else tx.create(db.doc(op.path), data);
    }
    tx.create(marker, { state: 'applied', planHash: artifact.planHash, backupHash: artifact.backupHash,
      entries: changes.map(({ op, leaves }) => ({ id: op.id, path: op.path,
        fields: leaves.map(item => item.field.join('.')) })) });
  }, commit ? undefined : { readOnly: true });
}

async function rollback(db, marker, artifact) {
  const journal = await marker.get();
  if (journal.get('state') === 'applied') {
    for (const entry of journal.get('entries')) {
      if (!artifact.before.has(entry.path)) {
        requireCondition(!(await db.doc(entry.path).listCollections()).length,
          'A migration-created document has descendants. Rollback stopped for review.');
      }
    }
  }
  await db.runTransaction(async tx => {
    const snapshot = await tx.get(marker);
    if (snapshot.exists) {
      requireCondition(snapshot.get('backupHash') === artifact.backupHash
        && snapshot.get('planHash') === artifact.planHash, 'Rollback artifacts differ from the committed journal.');
      if (snapshot.get('state') === 'rolled-back') return;
      requireCondition(snapshot.get('state') === 'applied' && journal.updateTime?.isEqual(snapshot.updateTime),
        'Migration journal changed during rollback preflight.');
      const entries = snapshot.get('entries');
      const docs = entries.length ? await tx.getAll(...entries.map(entry => db.doc(entry.path))) : [];
      for (const [index, doc] of docs.entries()) {
        const entry = entries[index];
        requireCondition(doc.exists && doc.updateTime.isEqual(snapshot.updateTime),
          'A migration target changed after apply. Rollback stopped for review.');
        const prior = artifact.before.get(entry.path);
        if (prior) updateLeaves(tx, doc.ref, rollbackLeaves(prior, entry.fields));
        else tx.delete(doc.ref);
      }
      tx.update(marker, { state: 'rolled-back' });
    } else {
      // An interrupted Auth-only run may have reservations but no Firestore changes.
      tx.create(marker, { state: 'rolled-back', planHash: artifact.planHash, backupHash: artifact.backupHash, entries: [] });
    }
  });
}

async function run(values, artifact, directory, app, target) {
  const db = getFirestore(app);
  db.settings({ useBigInt: true });
  const auth = getAuth(app);
  const marker = db.doc(`architectureMigrationJournal/${artifact.planHash}`);
  if (values.rollback) {
    await rollback(db, marker, artifact);
    console.log('Firestore rollback complete. Any provisioned Auth accounts remain for manual review.');
    return;
  }

  const state = await marker.get();
  if (state.exists) {
    requireCondition(state.get('state') === 'applied' && state.get('backupHash') === artifact.backupHash
      && state.get('planHash') === artifact.planHash, 'Migration journal is incompatible or already rolled back.');
    console.log('This plan already committed. No additional changes made.');
    return;
  }
  const workbookBytes = readFileSync(values.workbook);
  requireCondition(digest(workbookBytes) === artifact.report.workbookHash, 'Workbook changed since planning.');
  const workbook = readMigrationWorkbook(workbookBytes);
  const operations = orderedOperations(artifact.report.operations);
  const authOps = operations.filter(op => op.action === 'provision-auth-if-absent');
  const reservationFile = id => path.join(directory, `auth-${digest(id)}.json`);
  const reservations = new Map(authOps.flatMap(op => {
    let attempt;
    try {
      attempt = JSON.parse(privateFile(reservationFile(op.id)));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    requireCondition(attempt.email === op.fields.email && /^[0-9a-f-]{36}$/.test(attempt.uid), 'Invalid Auth reservation.');
    return [[op.id, attempt]];
  }));
  const refreshPlan = async requireProvisioned => {
    await verifyAuthBaseline(auth, artifact.accounts, reservations, requireProvisioned);
    const ignored = new Set([...reservations.values()].map(item => item.uid));
    const current = await plan(db, auth, workbook, artifact.report.workbookHash, ignored, target);
    requireCondition(digest(json(current)) === artifact.planHash, 'Live planner output changed. Review a fresh dry run.');
  };
  await refreshPlan(false);
  for (const op of authOps) {
    if (!reservations.has(op.id)) {
      const { email, displayName: name } = op.fields;
      reservations.set(op.id, reserveProvisioning({ email, name }, reservationFile(op.id)));
    }
  }
  const writes = operations.filter(op => op.action !== 'provision-auth-if-absent')
    .map(op => resolveOperation(op, reservations));
  await firestoreChanges(db, writes, artifact, marker, false);
  for (const op of authOps) {
    const reservation = reservations.get(op.id);
    const directorySource = op.sources[0];
    const [directoryDoc, role, binding, mentee] = await db.getAll(db.doc(directorySource.path),
      db.doc(`users/${reservation.uid}`), db.doc(`mentorBindings/${op.id.slice('auth:'.length)}`),
      db.doc(`mentees/${reservation.uid}`));
    requireCondition(directoryDoc.exists && equal(encode(directoryDoc.updateTime), directorySource.updateTime)
      && !role.exists && !binding.exists && !mentee.exists, 'Mentor identity or directory changed before provisioning.');
    const existing = await findUser(auth, reservation.email);
    requireCondition(!existing || existing.uid === reservation.uid, 'Another account now uses the planned mentor email.');
    await provisionAccount(auth, reservation, reservationFile(op.id), { reservedUid: reservation.uid });
  }
  await refreshPlan(true);
  await firestoreChanges(db, writes, artifact, marker, true);
  console.log(`Applied ${writes.length} Firestore operations and reconciled ${authOps.length} Auth reservations. No invitations sent.`);
}

async function main() {
  const { values } = parseArgs({ options: {
    apply: { type: 'boolean' }, rollback: { type: 'boolean' }, live: { type: 'boolean' }, emulator: { type: 'boolean' },
    plan: { type: 'string' }, backup: { type: 'string' }, workbook: { type: 'string' },
    confirm: { type: 'string' }, 'verified-rules-sha256': { type: 'string' }
  } });
  requireCondition(Boolean(values.live) !== Boolean(values.emulator) && Boolean(values.apply) !== Boolean(values.rollback)
    && values.plan && values.backup && (!values.apply || values.workbook),
  'Use either --live or --emulator and exactly one of --apply or --rollback, with --plan, --backup, --confirm and --workbook for apply.');
  requireCondition(!values.live, 'The historical migration executor is emulator-only.');
  const { app, target } = initializeScriptFirebase({
    live: values.live, requireFirestore: true, demoProject: 'demo-mentor-import'
  });
  try {
    requireCondition(!values.live || target === project, 'Unexpected Firebase project.');
    const artifact = verifyArtifacts(values, target);
    requireCondition(values.confirm === `${values.apply ? 'apply' : 'rollback'}:${artifact.planHash}`,
      'Explicit confirmation must match the verb and approved plan SHA-256.');
    ensurePrivateDirectory(path.resolve(privatePath));
    ensurePrivateDirectory(outputRoot);
    const directoryRoot = values.live ? outputRoot : path.join(outputRoot, target);
    ensurePrivateDirectory(directoryRoot);
    const directory = path.join(directoryRoot, `execution-${artifact.planHash}`);
    if (!values.apply) requireCondition(lstatSync(directory).isDirectory(), 'No execution journal for this plan.');
    ensurePrivateDirectory(directory);
    const lock = path.join(directoryRoot, 'execution.lock');
    mkdirSync(lock, { mode: 0o700 });
    try {
      const journal = json({ planHash: artifact.planHash, backupHash: artifact.backupHash });
      const journalFile = path.join(directory, 'artifacts.json');
      if (values.apply) writeOnce(journalFile, journal);
      requireCondition(privateFile(journalFile).toString() === journal, 'Execution must reuse its original backup and plan.');
      await run(values, artifact, directory, app, target);
    } finally {
      rmdirSync(lock);
    }
  } finally {
    await deleteApp(app);
  }
}

main().catch(error => {
  console.error('Migration stopped:', error.code ?? error.message);
  process.exitCode = 1;
});
