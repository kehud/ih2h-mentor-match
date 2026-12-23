import { existsSync, lstatSync, mkdtempSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { DocumentReference, FieldValue, GeoPoint, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { digest, ensurePrivateDirectory, initializeScriptFirebase, mentorIdentityCompatible, privatePath, writeExclusive, writeOnce } from './firebase-script-utils.mjs';
import { readMigrationWorkbook } from './migration-workbook-v2.mjs';

export const project = 'mentor-mentee-mvp';
export const cohort = 'מחזור ט';
export const outputRoot = path.join(privatePath, 'architecture-migration');
const VectorValue = FieldValue.vector([]).constructor;
const backupCollections = [
  'users', 'mentees', 'adminMentors', 'mentors', 'mentorBindings', 'matches',
  'mentorAssignments', 'mentorSharedProfiles', 'mentorInvitations', 'passwordResetSessions'
];

const targetCollections = ['mentorProfiles', 'menteeProfiles', 'privateIntake', 'invitations'];
export const inventoryCollections = [...backupCollections, ...targetCollections];

export function encode(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    return { type: 'double', value: Object.is(value, -0) ? '-0' : String(value) };
  }
  if (typeof value === 'bigint') return { type: 'integer', value: value.toString() };
  if (value instanceof Timestamp) return { type: 'timestamp', seconds: value.seconds, nanoseconds: value.nanoseconds };
  if (value instanceof GeoPoint) return { type: 'geoPoint', latitude: value.latitude, longitude: value.longitude };
  if (value instanceof DocumentReference) return { type: 'reference', path: value.path };
  if (value instanceof VectorValue) return { type: 'vector', values: value.toArray().map(encode) };
  if (value instanceof Uint8Array) return { type: 'bytes', base64: Buffer.from(value).toString('base64') };
  if (Array.isArray(value)) return { type: 'array', values: value.map(encode) };
  if (value && [null, Object.prototype].includes(Object.getPrototypeOf(value))) {
    return { type: 'map', fields: Object.fromEntries(Object.keys(value).sort().map(key => [key, encode(value[key])])) };
  }
  throw new Error('Unsupported Firestore value type. Backup is incomplete.');
}

// The SDK writes safe integral Numbers as integers and reads them as BigInt
// with useBigInt enabled. This equivalence is for comparisons only.
export function comparableValue(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && !Object.is(value, -0)) return BigInt(value);
  if (Array.isArray(value)) return value.map(comparableValue);
  if (value && [null, Object.prototype].includes(Object.getPrototypeOf(value))) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, comparableValue(item)]));
  }
  return value;
}

export function sameFirestoreValue(left, right) {
  if (left === undefined || right === undefined) return left === right;
  return JSON.stringify(encode(comparableValue(left))) === JSON.stringify(encode(comparableValue(right)));
}

export async function authInventory(auth) {
  const accounts = [];
  let token;
  do {
    const page = await auth.listUsers(1000, token);
    for (const user of page.users) {
      const { uid, email, emailVerified, phoneNumber, displayName, photoURL, disabled,
        customClaims, tokensValidAfterTime, tenantId } = user;
      accounts.push({
        uid, email, emailVerified, phoneNumber, displayName, photoURL, disabled, customClaims,
        tokensValidAfterTime, tenantId, metadata: user.metadata.toJSON(),
        providers: user.providerData.map(provider => provider.toJSON())
      });
    }
    token = page.pageToken;
  } while (token);
  return accounts.sort((a, b) => a.uid.localeCompare(b.uid));
}

async function firestoreBackup(db) {
  const collections = [];
  const documents = [];
  const missingParents = [];
  async function walk(collection) {
    const refs = (await collection.listDocuments()).sort((a, b) => a.path.localeCompare(b.path));
    const stats = { path: collection.path, documents: 0 };
    collections.push(stats);
    for (let start = 0; start < refs.length; start += 100) {
      for (const snapshot of await db.getAll(...refs.slice(start, start + 100))) {
        const children = await snapshot.ref.listCollections();
        if (snapshot.exists) {
          documents.push({
            path: snapshot.ref.path, createTime: encode(snapshot.createTime),
            updateTime: encode(snapshot.updateTime), data: encode(snapshot.data())
          });
          stats.documents++;
        } else if (children.length) {
          missingParents.push(snapshot.ref.path);
        } else {
          throw new Error('A document disappeared during traversal. Repeat the backup with writes paused.');
        }
        for (const child of children.sort((a, b) => a.path.localeCompare(b.path))) await walk(child);
      }
    }
  }
  for (const root of (await db.listCollections()).sort((a, b) => a.path.localeCompare(b.path))) await walk(root);
  return { collections, documents, missingParents };
}

const json = value => JSON.stringify(value, null, 2) + '\n';
const emailKey = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const precondition = document => ({ path: document.ref.path, updateTime: encode(document.updateTime) });

async function backup(db, auth, target, directoryRoot) {
  const startedAt = new Date().toISOString();
  const [firestore, accounts] = await Promise.all([firestoreBackup(db), authInventory(auth)]);
  const directory = mkdtempSync(path.join(directoryRoot, 'backup-'));
  const files = { 'firestore.json': json(firestore), 'auth-metadata.json': json(accounts) };
  for (const [name, contents] of Object.entries(files)) writeExclusive(path.join(directory, name), contents);
  const checksums = Object.fromEntries(Object.entries(files).map(([name, contents]) => [name, digest(contents)]));
  for (const [name, hash] of Object.entries(checksums)) {
    if (digest(readFileSync(path.join(directory, name))) !== hash) throw new Error('Backup checksum mismatch.');
  }
  writeExclusive(path.join(directory, 'manifest.json'), json({
    version: 1, project: target, database: '(default)', startedAt, finishedAt: new Date().toISOString(),
    consistency: 'rolling Firestore reads and separately paginated Auth metadata',
    documents: firestore.documents.length, accounts: accounts.length, checksums,
    repositoryRulesSha256: digest(readFileSync(new URL('../firestore.rules', import.meta.url)))
  }));
  console.log(`Backup complete: ${directory} (${firestore.documents.length} documents, ${accounts.length} Auth accounts)`);
}

function requireState(condition, message) {
  if (!condition) throw new Error(message);
}

function privateFile(filename) {
  const stat = lstatSync(filename);
  requireState(stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077), 'Use owner-only backup files.');
  return readFileSync(filename);
}
export function verifyBackup(directory, target, { recovery = false } = {}) {
  const bytes = privateFile(path.join(directory, 'manifest.json'));
  const manifest = JSON.parse(bytes);
  const started = Date.parse(manifest.startedAt);
  const finished = Date.parse(manifest.finishedAt);
  requireState(manifest.version === 1 && manifest.project === target && manifest.database === '(default)'
    && started <= finished && finished <= Date.now() && (recovery || Date.now() - started < 7_200_000), 'A matching fresh backup is required.');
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
  return { hash: digest(bytes), paths, uids, missingParents, started };
}

// This is a closed, one-cohort operation. Never decode arbitrary backup fields into writes.
const rootFields = ['reasons', 'matchedAreas'];
const rootPath = /^matches\/[^/]+$/;
const protectedPath = /^(?:users|mentorAssignments)\/[^/]+$|\/(?:mentorView|menteeView)\/[^/]+$/;

function archivedDetails(archive) {
  const changes = new Map();
  let empty = 0;
  for (const [name, record] of archive.paths) {
    if (!rootPath.test(name)) continue;
    const fields = record.data.fields;
    if (!rootFields.some(key => Object.hasOwn(fields, key))) continue;
    const view = archive.paths.get(name + '/menteeView/details')?.data.fields;
    const values = {};
    const blank = rootFields.every(key => fields[key]?.type === 'map' && !Object.keys(fields[key].fields).length);
    if (blank) empty++;
    for (const key of rootFields) {
      const original = fields[key];
      requireState(original?.type === 'map', 'Both legacy fields must be present as maps.');
      values[key] = {};
      if (!blank) {
        for (const locale of ['en', 'he']) {
          const list = original.fields[locale];
          const destination = key + (locale === 'en' ? 'En' : 'He');
          requireState(list?.type === 'array' && Array.isArray(list.values) && list.values.length > 0
            && list.values.every(item => typeof item === 'string' && item.trim())
            && isDeepStrictEqual(list, view?.[destination]), 'Missing or unequal bilingual mentee-view content.');
          values[key][locale] = list.values;
        }
      }
      requireState(isDeepStrictEqual(encode(values[key]), original), 'Unrecognized legacy field shape.');
    }
    changes.set(name, values);
  }
  requireState(changes.size === 71 && empty === 1, 'Expected 71 paired roots, 142 fields and exactly one empty pair.');
  return changes;
}

function checkRelationships(roots, users, assignments) {
  const user = new Map(users.map(doc => [doc.id, doc.data()]));
  const assignment = new Map(assignments.map(doc => [doc.id, doc.data()]));
  const keys = users.filter(doc => doc.get('role') === 'mentor').map(doc => doc.get('mentorKey'));
  requireState(new Set(keys).size === keys.length, 'Ambiguous mentor key ownership.');
  const selected = roots.filter(doc => doc.get('decision') === 'selected');
  const locked = users.filter(doc => doc.get('selection') !== undefined);
  requireState(selected.length === locked.length && locked.length === assignments.length,
    'Selection, assignment and selected match counts differ.');
  for (const doc of roots) {
    const { mentorKey, mentorUid, menteeUid, decision } = doc.data();
    const mentee = user.get(menteeUid);
    const mentor = user.get(mentorUid);
    requireState(mentee?.role === 'mentee' && mentor?.role === 'mentor'
      && typeof mentorKey === 'string' && mentorKey && mentor.mentorKey === mentorKey,
    'Match ownership is incomplete or inconsistent.');
    if (decision !== 'selected') continue;
    const pair = assignment.get(mentorKey);
    requireState(mentee.selection?.matchId === doc.id && mentee.selection.mentorKey === mentorKey
      && pair?.matchId === doc.id && pair.menteeUid === menteeUid && pair.mentorUid === mentorUid
      && pair.assignedAt instanceof Timestamp, 'Selected match, lock or assignment differs.');
  }
}

function matchesArchive(doc, record, stripped) {
  if (!record || !doc.exists || !isDeepStrictEqual(encode(doc.createTime), record.createTime)) return false;
  const fields = { ...record.data.fields };
  if (stripped) for (const key of rootFields) delete fields[key];
  return isDeepStrictEqual(encode(doc.data()), { type: 'map', fields });
}

export async function runRootDetails(db, target, directory, options, action) {
  const restore = action === 'restore';
  const apply = !!options.apply;
  requireState((restore || action === 'retire') && apply !== !!options['dry-run']
    && (!apply || (options['writers-paused'] && (restore || options['consumers-retired']))),
  'Explicit mode, paused writers and retired consumers are required for retirement.');
  const stat = lstatSync(directory);
  requireState(stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077),
    'Use an owner-only backup directory.');
  const archive = verifyBackup(directory, target, { recovery: restore });
  const changes = archivedDetails(archive);
  const scope = 'root-details';
  const plan = { version: 1, target, scope, backup: archive.hash, documents: changes.size,
    fields: changes.size * rootFields.length, bilingual: 70, empty: 1 };
  const receiptFile = path.join(directory, 'root-details-retired.json');
  const receipt = restore ? JSON.parse(privateFile(receiptFile)) : null;
  const retireHash = digest(json({ ...plan, action: 'retire' }));
  if (restore) {
    requireState(receipt?.retirement === retireHash && Array.isArray(receipt.versions)
      && receipt.versions.length === changes.size
      && receipt.versions.every(([name, version]) => changes.has(name) && isDeepStrictEqual(version, receipt.versions[0][1]))
      && digest(privateFile(path.join(directory, 'root-details-retire-preview.json'))) === retireHash,
      'Retirement receipt does not match this archive.');
  } else {
    requireState(!existsSync(receiptFile), 'This backup already has a retirement receipt.');
  }
  const versions = new Map(receipt?.versions);
  const preview = json({ ...plan, action, ...(restore ? { receipt: digest(json(receipt)) } : {}) });
  const confirmation = digest(preview);
  const previewFile = path.join(directory, 'root-details-' + action + '-preview.json');
  if (apply) {
    requireState(options.confirm === confirmation && digest(privateFile(previewFile)) === confirmation,
      'Confirmation does not match the reviewed preview.');
  }
  const refs = await db.runTransaction(async tx => {
    const [roots, users, assignments, menteeViews, mentorViews] = await Promise.all([
      tx.get(db.collection('matches')), tx.get(db.collection('users')), tx.get(db.collection('mentorAssignments')),
      tx.get(db.collectionGroup('menteeView')), tx.get(db.collectionGroup('mentorView'))
    ]);
    const expected = new Set([...archive.paths.keys()].filter(name => rootPath.test(name) || protectedPath.test(name)));
    const writes = [];
    for (const group of [roots, users, assignments, menteeViews, mentorViews]) {
      for (const doc of group.docs) {
        const name = doc.ref.path;
        const record = archive.paths.get(name);
        const patch = changes.get(name);
        const retired = restore && !!patch;
        requireState(expected.delete(name) && matchesArchive(doc, record, retired)
          && isDeepStrictEqual(encode(doc.updateTime), retired ? versions.get(name) : record.updateTime),
        'Protected data or version differs from the archive or retirement receipt.');
        if (patch) writes.push({ doc, patch });
      }
    }
    requireState(!expected.size && writes.length === 71, 'Missing protected document or unexpected target count.');
    checkRelationships(roots.docs, users.docs, assignments.docs);
    if (!restore) requireState(Date.now() - archive.started < 7_200_000, 'Backup expired during review.');
    if (apply) {
      for (const { doc, patch } of writes) {
        tx.update(doc.ref, restore ? patch : { reasons: FieldValue.delete(), matchedAreas: FieldValue.delete() },
          { lastUpdateTime: doc.updateTime });
      }
    }
    return writes.map(({ doc }) => doc.ref);
  }, apply ? { maxAttempts: 1 } : { readOnly: true });

  if (!apply) {
    requireState(writeOnce(previewFile, preview) || digest(privateFile(previewFile)) === confirmation,
      'Existing preview differs. Preserve it and investigate.');
    return { ...plan, action, mode: 'dry-run', holds: [], confirmation };
  }
  // Transactions do not return write versions. Pin them before resuming writers.
  try {
    const after = await db.getAll(...refs);
    requireState(after.length === changes.size && after.every(doc =>
      matchesArchive(doc, archive.paths.get(doc.ref.path), !restore)), 'Post-write verification failed.');
    if (!restore) {
      const versions = after.map(doc => [doc.ref.path, encode(doc.updateTime)]);
      requireState(versions.every(([, version]) => isDeepStrictEqual(version, versions[0][1])),
        'Post-retirement versions differ.');
      writeExclusive(receiptFile, json({ retirement: retireHash, versions }));
    }
  } catch (error) {
    throw new Error('Transaction committed. Keep writers paused and reconcile before proceeding. ' + error.message);
  }
  return { ...plan, action, mode: 'apply', verified: true, holds: [] };
}

function byKey(rows, key) {
  const index = new Map();
  for (const row of rows) {
    const value = key(row);
    if (!value) continue;
    const group = index.get(value) ?? [];
    group.push(row);
    index.set(value, group);
  }
  return index;
}

function migrationOperations(live, accounts, mentorLinks, protectedAssignments, profileCandidates, cohortProposals, workbookHash) {
  const operations = [];
  const holds = [];
  const add = (id, action, path, fields, sources, dependsOn = []) => {
    const [collection, key] = path.split('/');
    const existing = live[collection]?.get(key);
    operations.push({
      id, action, path, fields, sources, dependsOn,
      target: existing ? precondition(existing) : { expected: 'absent', acceptIdenticalOnRetry: true },
      onConflict: 'hold',
      ...(action === 'ensure-fields' || action === 'stage-private-fields' ? { fieldPolicy: 'fill-only' } : {})
    });
    return id;
  };
  const patch = (id, doc, fields, sources, dependsOn = []) => {
    const missing = {};
    for (const [key, value] of Object.entries(fields)) {
      const prior = doc.get(key);
      if (prior === undefined) missing[key] = value;
      else if (!sameFirestoreValue(prior, value)) {
        holds.push({ path: doc.ref.path, field: key, reason: 'Conflicting existing value; preserve it' });
        return null;
      }
    }
    return Object.keys(missing).length ? add(id, 'patch-missing', doc.ref.path, missing, sources, dependsOn) : null;
  };
  const mentors = new Map();
  const cohortMentors = new Set(profileCandidates.filter(item => item.type === 'mentor').map(item => item.mentorKey));
  const roster = mentorLinks.map(link => {
    const { mentorKey, email, uid, status } = link;
    const directory = live.adminMentors.get(mentorKey);
    const name = directory.get('mentorFullName') ?? '';
    const entry = { ...link, name, role: 'mentor', enrichment: cohortMentors.has(mentorKey) ? 'cohort-t-v2' : 'live-only' };
    if (status === 'conflict') {
      holds.push({ path: directory.ref.path, reason: 'Conflicting or missing mentor identity data' });
      return entry;
    }
    const accountId = `auth:${mentorKey}`;
    const mentorUid = uid ?? { uidFrom: accountId };
    const pathUid = uid ?? `{uidFrom:${accountId}}`;
    const sources = [precondition(directory)];
    const accountDependencies = uid ? [] : [add(accountId, 'provision-auth-if-absent', `auth/email/${email}`, {
      email, displayName: name, role: 'mentor', reservationKey: accountId,
      mechanism: 'mentee-import-private-uid-and-random-password-reservation', sendInvitation: false
    }, sources)];
    const roleFields = { role: 'mentor', mentorKey, email };
    const role = uid && live.users.get(uid);
    const roleId = role
      ? patch(`role:${mentorKey}`, role, { mentorKey }, sources)
      : add(`role:${mentorKey}`, 'ensure-fields', `users/${pathUid}`, roleFields, sources, accountDependencies);
    const binding = live.mentorBindings.get(mentorKey);
    const bindingId = binding ? null : add(`binding:${mentorKey}`, 'ensure-fields', `mentorBindings/${mentorKey}`,
      { uid: mentorUid }, sources, roleId ? [roleId] : []);
    const dependencies = [roleId, bindingId].filter(Boolean);
    mentors.set(mentorKey, { mentorUid, pathUid, dependencies });
    add(`profile:mentor:${mentorKey}`, 'ensure-fields', `mentorProfiles/${pathUid}`, {
      uid: mentorUid, ...(name ? { displayName: name } : {})
    }, sources, dependencies);
    return { ...entry, authOperation: uid ? null : accountId };
  });

  const authByUid = new Map(accounts.map(account => [account.uid, account]));
  const menteeUids = new Set();
  for (const [uid, profile] of live.mentees) {
    const user = live.users.get(uid);
    const email = emailKey(authByUid.get(uid)?.email);
    const identityIssue = !email ? 'No Auth identity with an email at this profile UID'
      : user?.get('role') !== 'mentee' ? 'No mentee role at this Auth UID'
      : email !== emailKey(user.get('email')) ? 'Role email differs from Auth'
      : email !== emailKey(profile.get('email')) ? 'Profile email differs from Auth' : null;
    if (identityIssue) {
      holds.push({ path: profile.ref.path, reason: identityIssue });
      continue;
    }
    menteeUids.add(uid);
    const fields = Object.fromEntries(['firstName', 'lastName', 'cohort'].map(key => [key, profile.get(key)])
      .filter(([, value]) => typeof value === 'string' && value.trim()));
    const cohortProposal = cohortProposals.find(item => item.key === `cohort:${uid}`);
    const sources = [precondition(profile), precondition(user)];
    const dependencies = [];
    if (cohortProposal) {
      fields.cohort = cohortProposal.value;
      const op = add(cohortProposal.key, 'fill-verified-blank', profile.ref.path, { cohort: fields.cohort }, sources);
      operations.at(-1).expectedField = cohortProposal.expected;
      dependencies.push(op);
    }
    add(`profile:mentee:${uid}`, 'ensure-fields', `menteeProfiles/${uid}`, { uid, ...fields },
      sources, dependencies);
  }
  for (const candidate of profileCandidates) {
    const mentor = mentors.get(candidate.mentorKey);
    const uid = mentor?.mentorUid ?? candidate.uid;
    const pathUid = mentor?.pathUid ?? candidate.uid;
    if (!pathUid || (candidate.type === 'mentee' && !menteeUids.has(uid))) continue;
    const profileId = `profile:${candidate.type}:${candidate.mentorKey ?? uid}`;
    add(`enrich:${candidate.type}:${candidate.mentorKey ?? uid}`, 'stage-private-fields', `privateIntake/${pathUid}`, {
      uid, role: candidate.type, cohort, v2: { fields: candidate.fields, workbookHash, row: candidate.workbookRow }
    }, [candidate.source], [profileId]);
  }

  for (const [id, match] of live.matches) {
    const menteeUid = match.get('menteeId');
    const mentor = mentors.get(match.get('mentorKey'));
    if (!menteeUids.has(menteeUid) || !mentor) {
      holds.push({ path: match.ref.path, reason: 'Unresolved participant UID' });
      continue;
    }
    patch(`match:${id}`, match, { menteeUid, mentorUid: mentor.mentorUid }, [], mentor.dependencies);
  }
  for (const assignment of protectedAssignments) {
    const { mentorKey, menteeUid, matchId } = assignment;
    const mentor = mentors.get(mentorKey);
    if (!assignment.consistent || !menteeUids.has(menteeUid) || !mentor) continue;
    const doc = live.mentorAssignments.get(mentorKey);
    const matchOp = operations.find(op => op.id === `match:${matchId}`);
    if (holds.some(hold => hold.path === `matches/${matchId}`)) continue;
    const dependencies = [...mentor.dependencies, ...(matchOp ? [matchOp.id] : [])];
    const assignmentOp = patch(`assignment:${mentorKey}`, doc, { mentorUid: mentor.mentorUid, matchId },
      [assignment.matchVersion], dependencies);
    const shared = live.mentorSharedProfiles.get(mentorKey);
    const assignedAt = shared?.get('assignedAt');
    if (assignedAt instanceof Timestamp && assignedAt.isEqual(doc.get('assignedAt'))
        && shared.get('menteeUid') === menteeUid && !holds.some(hold => hold.path === doc.ref.path)) {
      patch(`shared:${mentorKey}`, shared, { mentorUid: mentor.mentorUid }, [precondition(doc)],
        assignmentOp ? [assignmentOp] : dependencies);
    }
  }
  for (const [id, job] of live.mentorInvitations) {
    const mentor = mentors.get(job.get('mentorKey'));
    const state = job.get('state');
    const received = state === 'sent' && job.get('invitedAt') instanceof Timestamp
      && typeof job.get('messageId') === 'string' && job.get('messageId').trim();
    const explicitUid = job.get('recipientUid');
    const verifiedLegacyUid = mentor && typeof mentor.mentorUid === 'string'
      && emailKey(job.get('recipient')) === emailKey(authByUid.get(mentor.mentorUid)?.email)
      && job.get('reservedUid') === mentor.mentorUid
      && live.mentorBindings.get(job.get('mentorKey'))?.get('uid') === mentor.mentorUid ? mentor.mentorUid : null;
    // The dispatch UID is recorded by the worker before delivery. Reservations alone
    // do not prove which identity was used for an existing-account send.
    const recipientUid = received && (typeof explicitUid === 'string' && explicitUid
      ? explicitUid : verifiedLegacyUid);
    if (state === 'sent' && !recipientUid) {
      holds.push({ path: job.ref.path, reason: 'Sent invitation needs verified recipient UID evidence' });
    }
    if (state !== 'sent' && (state !== 'failed'
        || live.mentorAssignments.get(job.get('mentorKey'))?.get('invitationId') === id)) {
      holds.push({ path: job.ref.path, reason: 'Reconcile delivery state before invitation cutover' });
    }
    if (live.invitations.has(id)) {
      const existing = live.invitations.get(id);
      if (existing.get('sourcePath') !== job.ref.path
          || existing.get('history') !== JSON.stringify(encode(job.data()))
          || existing.get('recipientUid') !== (recipientUid || undefined) || existing.get('dispatchable') !== false) {
        holds.push({ path: existing.ref.path, reason: 'Invitation history collision' });
      }
      continue;
    }
    add(`invitation:${id}`, 'copy-history-create-only', `invitations/${id}`, {
      kind: 'mentor', sourcePath: job.ref.path, ...(recipientUid ? { recipientUid } : {}),
      history: encode(job.data()), dispatchable: false
    }, [precondition(job)]);
  }
  operations.sort((a, b) => a.id.localeCompare(b.id));
  roster.sort((a, b) => a.mentorKey.localeCompare(b.mentorKey));
  return { operations, roster, holds };
}

export async function plan(db, auth, workbook, workbookHash, ignoredAuthUids = new Set(), target = project) {
  const [snapshots, authAccounts] = await Promise.all([
    db.runTransaction(tx => Promise.all(inventoryCollections.map(name => tx.get(db.collection(name)))), { readOnly: true }),
    authInventory(auth)
  ]);
  const accounts = authAccounts.filter(account => !ignoredAuthUids.has(account.uid));
  const live = Object.fromEntries(inventoryCollections.map((name, i) => [
    name, new Map(snapshots[i].docs.map(doc => [doc.id, doc]))
  ]));
  const authByEmail = byKey(accounts, user => emailKey(user.email));
  const userByEmail = byKey(live.users.values(), doc => emailKey(doc.get('email')));
  const menteesByEmail = byKey(live.mentees.values(), doc => emailKey(doc.get('email')));
  const mentorsByEmail = byKey(live.adminMentors.values(), doc => emailKey(doc.get('mentorEmail')));
  const matchesByPair = byKey(live.matches.values(), doc => JSON.stringify([doc.get('menteeId'), doc.get('mentorKey')]));
  const bindingsByUid = byKey(live.mentorBindings.values(), doc => doc.get('uid'));
  const issues = workbook.errors.map(message => ({ reason: message }));
  const propose = [];
  const mentorLinks = [];
  for (const [mentorKey, mentor] of live.adminMentors) {
    const email = emailKey(mentor.get('mentorEmail'));
    const identities = authByEmail.get(email) ?? [];
    const roleDocs = userByEmail.get(email) ?? [];
    const binding = live.mentorBindings.get(mentorKey);
    const account = identities.length === 1 ? identities[0] : undefined;
    const role = account && live.users.get(account.uid);
    const conflicts = (mentorsByEmail.get(email)?.length ?? 0) > 1 || identities.length > 1
      || (!!binding && binding.get('uid') !== account?.uid)
      || roleDocs.some(doc => doc.id !== account?.uid)
      || (!!account && (live.mentees.has(account.uid) || !mentorIdentityCompatible(account, email)
        || (role && (role.get('role') !== 'mentor' || emailKey(role.get('email')) !== email
          || (role.get('mentorKey') && role.get('mentorKey') !== mentorKey)))
        || (bindingsByUid.get(account.uid) ?? []).some(doc => doc.id !== mentorKey)));
    const status = !email || conflicts ? 'conflict' : !account ? 'missing-auth'
      : binding && role?.get('mentorKey') === mentorKey ? 'bound' : 'review-binding';
    mentorLinks.push({ mentorKey, email, uid: account?.uid ?? null, status });
  }

  const protectedAssignments = [...live.mentorAssignments].map(([mentorKey, assignment]) => {
    const menteeUid = assignment.get('menteeUid');
    const profile = live.mentees.get(menteeUid);
    const matchId = profile?.get('selectedMatchId') ?? null;
    const match = live.matches.get(matchId);
    const selectedAt = profile?.get('selectedAt');
    const selectedRank = profile?.get('selectedMentorRank');
    const assignedAt = assignment.get('assignedAt');
    const consistent = profile?.get('selectedMentorKey') === mentorKey
      && match?.get('mentorKey') === mentorKey && match?.get('menteeId') === menteeUid
      && match?.get('decision') === 'selected'
      && (match.get('menteeUid') === undefined || match.get('menteeUid') === menteeUid)
      && (assignment.get('matchId') === undefined || assignment.get('matchId') === matchId)
      && assignedAt instanceof Timestamp
      && (selectedAt === undefined || (selectedAt instanceof Timestamp && selectedAt.isEqual(assignedAt)))
      && (selectedRank === undefined || sameFirestoreValue(selectedRank, match.get('rank')));
    if (!consistent) issues.push({ path: assignment.ref.path, reason: 'Assignment and selection do not reconcile' });
    return { mentorKey, menteeUid, matchId, consistent, assignedAt: encode(assignment.get('assignedAt') ?? null),
      invitationId: assignment.get('invitationId') ?? null, assignmentVersion: precondition(assignment),
      ...(match ? { matchVersion: precondition(match), rank: Number(match.get('rank')), score: Number(match.get('matchScore')) } : {}) };
  });
  const legacy = {
    collections: [...live.mentors.keys()],
    matchReferences: [...live.matches.values()].filter(doc => doc.get('mentorId') !== undefined
      || doc.get('mentorName') !== undefined || doc.get('mentorEmail') !== undefined).map(doc => doc.ref.path),
    danglingMatchReferences: [...live.matches.values()].filter(doc => !live.mentees.has(doc.get('menteeId'))
      || !live.adminMentors.has(doc.get('mentorKey'))).map(doc => doc.ref.path),
    orphanBindings: [...live.mentorBindings.keys()].filter(key => !live.adminMentors.has(key)),
    historicalInvitations: [...live.mentorInvitations.values()].filter(doc =>
      live.mentorAssignments.get(doc.get('mentorKey'))?.get('invitationId') !== doc.id).map(doc => ({
        path: doc.ref.path, state: doc.get('state') ?? null
      })),
    sharedProfilesOutsideCurrentAssignment: [...live.mentorSharedProfiles.values()].filter(doc => {
      const assignment = live.mentorAssignments.get(doc.id);
      const assignedAt = doc.get('assignedAt');
      return !assignment || assignment.get('menteeUid') !== doc.get('menteeUid')
        || !(assignedAt instanceof Timestamp) || !assignedAt.isEqual(assignment.get('assignedAt'));
    }).map(doc => doc.ref.path),
    selectionsWithoutAssignment: [...live.mentees.values()].filter(doc => doc.get('selectedMentorKey')
      && live.mentorAssignments.get(doc.get('selectedMentorKey'))?.get('menteeUid') !== doc.id).map(doc => doc.ref.path)
  };
  for (const path of legacy.selectionsWithoutAssignment) {
    issues.push({ path, reason: 'Legacy selection has no matching assignment' });
  }
  for (const profile of live.mentees.values()) {
    const hasSelectionFields = ['selectedMatchId', 'selectedMentorKey', 'selectedMentorRank', 'selectedAt']
      .some(field => profile.get(field) !== undefined);
    if (hasSelectionFields && !profile.get('selectedMentorKey')) {
      issues.push({ path: profile.ref.path, reason: 'Incomplete legacy selection markers' });
    }
  }
  const claimedMatches = new Set(protectedAssignments.filter(item => item.consistent).map(item => item.matchId));
  for (const match of live.matches.values()) {
    if (match.get('decision') === 'selected' && !claimedMatches.has(match.id)) {
      issues.push({ path: match.ref.path, reason: 'Selected match has no reconciled assignment' });
    }
  }
  const workMentees = new Map();
  const profileCandidates = [];
  for (const { row, menteeEmail, cohort: importedCohort, ...fields } of workbook.rows.Mentees) {
    const [profile, ...duplicates] = menteesByEmail.get(menteeEmail) ?? [];
    const [account, ...authDuplicates] = authByEmail.get(menteeEmail) ?? [];
    if (!profile || duplicates.length || !account || authDuplicates.length || account.disabled || account.uid !== profile.id
      || live.users.get(account.uid)?.get('role') !== 'mentee'
      || emailKey(live.users.get(account.uid)?.get('email')) !== menteeEmail) {
      issues.push({ sheet: 'Mentees', row, reason: 'Missing or conflicting mentee profile, role, or Auth UID' });
      continue;
    }
    const storedCohort = profile.get('cohort');
    if ((importedCohort && importedCohort !== cohort) || (storedCohort != null && typeof storedCohort !== 'string')
        || (storedCohort?.trim() && storedCohort.trim() !== cohort)) {
      issues.push({ sheet: 'Mentees', row, reason: 'Cohort conflict or outside the cohort ט pilot' });
      continue;
    }
    if (!storedCohort?.trim() && importedCohort !== cohort) {
      issues.push({ sheet: 'Mentees', row, reason: 'No verified cohort ט evidence' });
      continue;
    }
    workMentees.set(menteeEmail, profile);
    const source = precondition(profile);
    if (!storedCohort?.trim()) propose.push({
      key: `cohort:${profile.id}`, type: 'fillMissingCohort', ...source,
      expected: storedCohort === undefined ? { present: false } : { present: true, value: storedCohort },
      value: cohort, workbookRow: row
    });
    // These are private review candidates, never publish or use them as blind replacement patches.
    const nonempty = Object.fromEntries(Object.entries(fields).filter(([, value]) => !Array.isArray(value) || value.length));
    if (Object.keys(nonempty).length) profileCandidates.push({
      type: 'mentee', uid: profile.id, source, workbookRow: row, fields: nonempty
    });
  }

  const checkedMatches = [];
  const timestampAmbiguities = [];
  const pilotMentors = new Set();
  for (const row of workbook.rows.Matches) {
    const mentee = workMentees.get(row.menteeEmail);
    if (!mentee) continue;
    const [mentor, ...duplicates] = mentorsByEmail.get(row.mentorEmail) ?? [];
    if (!mentor || duplicates.length) {
      issues.push({ sheet: 'Matches', row: row.row, reason: 'Missing or ambiguous live mentor key' });
      continue;
    }
    pilotMentors.add(row.mentorEmail);
    const [match, ...otherMatches] = matchesByPair.get(JSON.stringify([mentee.id, mentor.id])) ?? [];
    if (!match || otherMatches.length) {
      issues.push({ sheet: 'Matches', row: row.row, reason: 'Missing or ambiguous live match; no match creation planned' });
      timestampAmbiguities.push({
        row: row.row, excelSerial: row.generatedAt.excelSerial,
        reason: 'No unique live timestamp; confirm the workbook time basis before any future creation'
      });
      continue;
    }
    const rank = Number(match.get('rank')), score = Number(match.get('matchScore'));
    if (rank !== row.rank || score !== row.matchScore) {
      issues.push({ sheet: 'Matches', row: row.row, reason: 'Workbook rank or score differs; preserve live value' });
    }
    const generatedAt = match.get('generatedAt');
    if (!(generatedAt instanceof Timestamp)) {
      issues.push({ sheet: 'Matches', row: row.row, reason: 'Live generatedAt is missing or invalid; hold for review' });
    }
    checkedMatches.push({
      row: row.row, id: match.id, ...precondition(match), decision: match.get('decision'), rank, score,
      protected: mentee.get('selectedMatchId') === match.id || match.get('decision') === 'selected',
      generatedAt: encode(generatedAt ?? null), timestampPolicy: 'preserve-live',
      reviewOnly: Object.fromEntries(Object.entries(row).filter(([key, value]) =>
        /Reasons|Areas/.test(key) && Array.isArray(value) && value.length > 0))
    });
  }
  for (const { row, mentorEmail, ...fields } of workbook.rows.Mentors) {
    const directory = mentorsByEmail.get(mentorEmail) ?? [];
    if (directory.length !== 1) {
      issues.push({ sheet: 'Mentors', row, reason: 'Missing or ambiguous live mentor directory record' });
      continue;
    }
    if (!pilotMentors.has(mentorEmail)) continue;
    const link = mentorLinks.find(item => item.mentorKey === directory[0].id);
    const nonempty = Object.fromEntries(Object.entries(fields).filter(([, value]) => !Array.isArray(value) || value.length));
    if (link && link.status !== 'conflict' && Object.keys(nonempty).length) profileCandidates.push({
      type: 'mentor', uid: link.uid, mentorKey: link.mentorKey, identityStatus: link.status,
      source: precondition(live.adminMentors.get(link.mentorKey)), workbookRow: row, fields: nonempty
    });
  }
  const migration = migrationOperations(live, accounts, mentorLinks, protectedAssignments, profileCandidates, propose, workbookHash);
  const report = {
    version: 5, project: target, cohort, workbookHash, dateSystem: workbook.dateSystem, applySupported: false, executorCompatible: true,
    counts: Object.fromEntries(backupCollections.map(name => [name, live[name].size])),
    authCount: accounts.length, workbookCounts: Object.fromEntries(Object.entries(workbook.rows).map(([k,v]) => [k,v.length])),
    // Historical planning produces proposals only.
    proposals: issues.length ? [] : propose, profileCandidates, checkedMatches, protectedAssignments,
    mentorLinks, legacy, issues, timestampAmbiguities, ...migration,
    sourceVersions: inventoryCollections.flatMap(name => [...live[name].values()].map(precondition)),
    executionGates: [
      'Verify fresh backup, rules baseline, roster, and rollback rehearsal. Recheck Auth and Firestore drift under a write pause.',
      'Resolve all holds, and use dependency order with the journaled UID for each uidFrom token.',
      'Recheck exact email, UID, role, and binding before each account operation. Commit role and reverse binding together.',
      'Keep compatibility readers and rules until reconciliation. Do not send or queue any invitations during provisioning.',
      'Enable target readers only after verifying ownership, private intake denial, assignment revocation, and historical evidence.'
    ],
    reviewRequired: Boolean(issues.length || migration.holds.length)
  };
  return report;
}

function saveReport(prefix, report, directoryRoot) {
  const contents = json(report);
  const file = path.join(directoryRoot, `${prefix}-${digest(contents)}.json`);
  if (!writeOnce(file, contents)) {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)
        || digest(readFileSync(file)) !== digest(contents)) throw new Error('Existing report is incompatible.');
  }
  return file;
}

async function main() {
  const { values } = parseArgs({ options: {
    live: { type: 'boolean' }, emulator: { type: 'boolean' }, backup: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, workbook: { type: 'string' },
    'restore-root-details': { type: 'string' }, apply: { type: 'boolean' }, confirm: { type: 'string' }, 'writers-paused': { type: 'boolean' }
  } });
  const restore = values['restore-root-details'];
  requireState(Boolean(values.live) !== Boolean(values.emulator), 'Choose --live or --emulator.');
  if (restore !== undefined) {
    requireState(restore && !values.backup && values.workbook === undefined
      && Boolean(values.apply) !== Boolean(values['dry-run'])
      && (values.apply ? values['writers-paused'] && /^[a-f0-9]{64}$/.test(values.confirm ?? '') : values.confirm === undefined),
    'Use --restore-root-details DIR with --dry-run or --apply --confirm HASH --writers-paused.');
  } else {
    requireState(!values.apply && !values['writers-paused'] && values.confirm === undefined
      && Boolean(values.backup) !== Boolean(values['dry-run']) && Boolean(values.workbook) === Boolean(values['dry-run']),
    'Choose --backup or --dry-run --workbook PATH.');
    if (values.live && !values.backup) throw new Error('Historical workbook planning is emulator-only.');
  }
  const bytes = values.workbook ? readFileSync(values.workbook) : null;
  const workbook = bytes && readMigrationWorkbook(bytes);
  const { app, target } = initializeScriptFirebase({ live: values.live, requireFirestore: true, demoProject: 'demo-mentor-import' });
  try {
    if (values.live && target !== project) throw new Error('Unexpected project. No Firebase operation performed.');
    ensurePrivateDirectory(path.resolve(privatePath));
    const directoryRoot = values.live ? outputRoot : path.join(outputRoot, target);
    ensurePrivateDirectory(outputRoot);
    ensurePrivateDirectory(directoryRoot);
    const db = getFirestore(app);
    db.settings({ useBigInt: true });
    if (restore) {
      const report = await runRootDetails(db, target, restore, values, 'restore');
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    const auth = getAuth(app);
    if (values.backup) await backup(db, auth, target, directoryRoot);
    else {
      const report = await plan(db, auth, workbook, digest(bytes), new Set(), target);
      const file = saveReport('plan', report, directoryRoot);
      const roster = saveReport('roster', { project: target, workbookHash: report.workbookHash,
        missingCount: report.roster.filter(row => row.status === 'missing-auth').length, mentors: report.roster }, directoryRoot);
      console.log(`Plan: ${file} (${report.operations.length} planned operations, ${report.issues.length} validation issues, ${report.holds.length} holds)`);
      console.log(`Roster: ${roster}`);
      console.log(`Mentor accounts missing: ${report.mentorLinks.filter(row => row.status === 'missing-auth').length}. Identity conflicts: ${report.mentorLinks.filter(row => row.status === 'conflict').length}. Timestamp ambiguities: ${report.timestampAmbiguities.length}.`);
      if (report.reviewRequired) process.exitCode = 2;
    }
  } finally {
    await deleteApp(app);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('Recovery operation did not complete:', error.code ?? error.message);
    process.exitCode = 1;
  });
}
