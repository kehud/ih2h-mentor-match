import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHmac } from 'node:crypto';
import XLSX from 'xlsx';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import { initializeApp as initializeClient, deleteApp as deleteClient } from 'firebase/app';
import { getAuth as getClientAuth, connectAuthEmulator, verifyPasswordResetCode,
  confirmPasswordReset, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore as getClientFirestore, connectFirestoreEmulator, doc, getDocFromServer,
  collection, query, where, getDocsFromServer, runTransaction, serverTimestamp } from 'firebase/firestore';
import { exportCredentials, runImport } from './import-matches.mjs';
import { runImportV2 } from './import-v2.mjs';
import { enrichCanonicalProfile, publishAssignmentProfile } from './publish-assignment-profile.mjs';
import { digest } from './firebase-script-utils.mjs';
import { loadV2Workbook } from './migration-workbook-v2.mjs';
import { encode } from './migration-recovery.mjs';

assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '', /^(localhost|127\.0\.0\.1):\d+$/);
assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? '', /^(localhost|127\.0\.0\.1):\d+$/);
// SheetJS ESM needs the Node adapter for fixture writes and importer readFile calls.
XLSX.set_fs(fs);
const app = initializeApp({ projectId: 'demo-mentor-import' });
const db = getFirestore(app);
const auth = getAuth(app);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mentor-import-'));
const execute = promisify(execFile);
const secret = 'local-emulator-test-key';
const mentorKey = email => `m_${createHmac('sha256', secret).update(email).digest('hex')}`;
after(async () => {
  await deleteApp(app);
  fs.rmSync(root, { recursive: true, force: true });
});

function row(menteeEmail, mentorEmail = 'mentor@example.test') {
  return {
    menteeEmail, menteeName: 'Test Mentee', cohort: 'test cohort', mentorEmail,
    rank: 1, matchScore: 91, mentorName: 'Test Mentor', decision: 'pending', generatedAt: 46000,
    mentorBioEn: 'Bio', mentorBioHe: 'Bio',
    mentorProfessionalBackgroundEn: 'Background', mentorProfessionalBackgroundHe: 'Background',
    mentorInterestsEn: '["interest"]', mentorInterestsHe: '["interest"]',
    reasonsEn: '["reason"]', reasonsHe: '["reason"]',
    matchedAreasEn: '["area"]', matchedAreasHe: '["area"]'
  };
}

function workbook(label, rows, extraRows) {
  const input = path.join(root, `${label}.xlsx`);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), 'Matches');
  if (extraRows) XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(extraRows), 'More matches');
  XLSX.writeFile(book, input);
  return { input, secret, db, auth, output: path.join(root, label) };
}

async function assertCanSignIn(email, password) {
  const endpoint = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true })
  });
  await response.body?.cancel();
  assert.ok(response.ok, 'The Auth emulator should accept the account password');
}

test('protect existing selections while provisioning new legacy accounts', async () => {
  const stamp = Timestamp.fromMillis(1730000000000);
  const keptEmail = 'retained-mentor@example.test';
  const otherEmail = 'other-mentor@example.test';
  const keptKey = mentorKey(keptEmail);
  const otherKey = mentorKey(otherEmail);
  const keptId = digest(JSON.stringify(['old-0', keptKey]));
  const oldRows = [
    { ...row('old-0@example.test', keptEmail), rank: 2, decision: 'liked' },
    { ...row('old-1@example.test', otherEmail), cohort: 'conflict' }
  ];
  const extraRow = row(' OLD-0@EXAMPLE.TEST ', 'replacement@example.test');
  const authBefore = [];
  const protectedRefs = [];
  const activeProfiles = [];
  const staleRefs = [];
  for (let i = 0; i < 3; i++) {
    const uid = `old-${i}`;
    const email = `${uid}@example.test`;
    const selectedKey = [keptKey, otherKey, otherKey][i];
    const matchId = i === 0 ? keptId : `legacy-${i}`;
    authBefore.push((await auth.createUser({ uid, email, password: 'existing-password', displayName: 'Original' })).toJSON());
    const role = db.doc(`users/${uid}`);
    const profile = db.doc(`mentees/${uid}`);
    const match = db.doc(`matches/${matchId}`);
    await role.create({ role: 'mentee', firstLoginAt: stamp, lastLoginAt: stamp });
    await profile.create({
      email, cohort: i === 0 ? 'test cohort' : 'original', firstName: 'Original', status: 'inactive',
      createdAt: stamp, firstSelectionAt: stamp, feedbackActionCount: 4,
      ...(i === 1 ? { selectedMentorKey: selectedKey, selectedAt: null } : {
        selectedAt: stamp, selectedMatchId: matchId, selectedMentorKey: selectedKey, selectedMentorRank: 1
      })
    });
    await match.create({
      menteeId: uid, mentorKey: i === 1 ? 'removed-mentor' : selectedKey,
      rank: 1, decision: 'selected', legacyField: true
    });
    protectedRefs.push(role);
    if (i === 2) protectedRefs.push(profile, match);
    else activeProfiles.push(profile);
    if (i === 1) staleRefs.push(match);
  }
  const extraLegacy = db.doc('matches/extra-legacy');
  await extraLegacy.create({ menteeId: 'old-0', mentorKey: keptKey, rank: 5, decision: 'passed' });
  staleRefs.push(extraLegacy);
  for (const [key, uid] of [[keptKey, 'old-0'], ['orphaned-assignment', 'old-1'], [otherKey, 'old-2']]) {
    const ref = db.doc(`mentorAssignments/${key}`);
    await ref.create({ menteeUid: uid, assignedAt: stamp });
    (uid === 'old-2' ? protectedRefs : staleRefs).push(ref);
  }
  const mentor = db.doc(`adminMentors/${keptKey}`);
  await mentor.create({ mentorEmail: keptEmail, mentorFullName: 'Original Mentor' });
  protectedRefs.push(mentor);

  const before = await db.getAll(...protectedRefs);
  const profilesBefore = await db.getAll(...activeProfiles);
  const newRows = Array.from({ length: 10 }, (_, i) => row(`new-${i}@example.test`));
  const duplicate = { ...newRows[0], menteeEmail: ' NEW-0@EXAMPLE.TEST ', mentorEmail: ' MENTOR@EXAMPLE.TEST ' };
  const options = workbook('main', [...oldRows, ...newRows, duplicate], [extraRow]);
  const offline = await runImport({ input: options.input, secret, dryRun: true });
  assert.equal(offline.offline, true);
  assert.equal(offline.incomingMatches, 13);
  assert.equal(offline.deletedMatches, null);
  const dryRun = await runImport({ ...options, dryRun: true });
  assert.equal(dryRun.offline, false);
  assert.deepEqual(dryRun.errors, []);
  assert.equal(dryRun.duplicates, 1);
  assert.equal(fs.existsSync(options.output), false);
  await assert.rejects(auth.getUserByEmail(newRows[0].menteeEmail), { code: 'auth/user-not-found' });
  for (const [index, profile] of (await db.getAll(...activeProfiles)).entries()) {
    assert.ok(profile.updateTime.isEqual(profilesBefore[index].updateTime));
  }
  assert.ok((await db.getAll(...staleRefs)).every(doc => doc.exists));
  assert.equal((await db.doc(`matches/${keptId}`).get()).get('decision'), 'selected');

  const summary = await runImport(options);
  assert.deepEqual(summary.errors, []);
  assert.deepEqual(summary.conflicts, [
    { email: 'old-0@example.test', message: 'V1 skipped a protected selection or assignment' },
    { email: 'old-1@example.test', message: 'Existing cohort differs from workbook' },
    { email: 'old-1@example.test', message: 'V1 skipped a protected selection or assignment' }
  ]);
  const totals = {
    createdUsers: 10, existingUsers: 2, replacedMentees: 0, replacedMatches: 0,
    deletedMatches: 0, addedMatches: 10, existingMatches: 0, resetSelections: 0, resetAssignments: 0
  };
  for (const [key, count] of Object.entries(totals)) {
    assert.equal(dryRun[key], count, `dry run: ${key}`);
    assert.equal(summary[key], count, key);
  }
  assert.equal(summary.duplicates, 1);
  assert.equal(fs.statSync(summary.credentialsFile).mode & 0o777, 0o600);
  const csv = fs.readFileSync(summary.credentialsFile, 'utf8');
  assert.equal(csv.trim().split('\r\n').length, 11);
  assert.doesNotMatch(csv, /old-\d/);
  const credentials = XLSX.utils.sheet_to_json(XLSX.read(csv, { type: 'string', raw: true }).Sheets.Sheet1);
  assert.equal(credentials.length, 10);
  assert.ok(credentials.every(row => !Object.hasOwn(row, 'password')));
  const link = new URL(await auth.generatePasswordResetLink(credentials[0].email));
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:resetPassword?key=demo`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ oobCode: link.searchParams.get('oobCode'), newPassword: 'Chosen-password8' })
  });
  await response.body?.cancel();
  assert.ok(response.ok, 'An imported user can set a password using a Firebase action code');
  await assertCanSignIn(credentials[0].email, 'Chosen-password8');
  const newUser = await auth.getUserByEmail(newRows[0].menteeEmail);
  const newMentee = await db.doc(`mentees/${newUser.uid}`).get();
  assert.equal(newMentee.get('firstName'), 'Test');
  assert.equal(newMentee.get('cohort'), 'test cohort');
  assert.equal(newMentee.get('createdAt').toMillis(), Date.parse(newUser.metadata.creationTime));

  assert.ok((await db.getAll(...staleRefs)).every(doc => doc.exists));
  for (const [index, profile] of (await db.getAll(...activeProfiles)).entries()) {
    assert.deepEqual(profile.data(), profilesBefore[index].data());
  }

  const repeat = await runImport(options);
  assert.deepEqual(repeat.errors, []);
  for (const key of ['addedMatches', 'deletedMatches', 'replacedMatches', 'replacedMentees',
    'resetSelections', 'resetAssignments', 'createdUsers']) assert.equal(repeat[key], 0, key);
  assert.equal(repeat.existingMatches, 10);
  assert.equal(repeat.credentialsFile, undefined);
  const unchanged = [...before, ...profilesBefore];
  for (const [index, doc] of (await db.getAll(...unchanged.map(snapshot => snapshot.ref))).entries()) {
    assert.deepEqual(doc.data(), unchanged[index].data(), doc.ref.path);
    assert.ok(doc.updateTime.isEqual(unchanged[index].updateTime), doc.ref.path);
  }
  for (const user of authBefore) {
    assert.deepEqual((await auth.getUser(user.uid)).toJSON(), user);
    await assertCanSignIn(user.email, 'existing-password');
  }
});

test('conflicting or malformed rows stop all provisioning before writes', async () => {
  const candidate = row('invalid-batch@example.test');
  const other = { ...row('bad-score@example.test'), matchScore: '' };
  const options = workbook('invalid', [candidate], [{ ...candidate, matchScore: 10 }, other]);
  const result = await runImport(options);
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0], /^Sheet "More matches", Row 2: Conflicting/);
  assert.match(result.errors[1], /^Sheet "More matches", Row 3: Invalid matchScore/);
  assert.equal(fs.existsSync(options.output), false);
  await assert.rejects(auth.getUserByEmail(candidate.menteeEmail), { code: 'auth/user-not-found' });
});

test('reuse an existing Auth UID and backfill missing documents from original account creation', async () => {
  const email = 'auth-only@example.test';
  const user = await auth.createUser({ email, password: 'original-secret', displayName: 'Existing Name' });
  const { menteeName, cohort, ...legacy } = row(email);
  const options = workbook('legacy', [legacy]);
  const result = await runImport(options);
  assert.deepEqual(result.errors, []);
  assert.equal(result.existingUsers, 1);
  assert.equal(result.credentialsFile, undefined);
  const profile = await db.doc(`mentees/${user.uid}`).get();
  assert.equal(profile.get('firstName'), 'Existing');
  assert.equal(profile.get('createdAt').toMillis(), Date.parse(user.metadata.creationTime));
  assert.equal(profile.get('cohort'), undefined);
  const withCohort = workbook('backfill', [row(email)]);
  assert.deepEqual((await runImport(withCohort)).errors, []);
  const updated = await profile.ref.get();
  assert.deepEqual(updated.data(), profile.data());
  assert.ok(updated.updateTime.isEqual(profile.updateTime));
  await assertCanSignIn(email, 'original-secret');
});

test('a failed replacement leaves the old matches, selection, and assignment together', async () => {
  const email = 'atomic-replacement@example.test';
  const uid = 'atomic-replacement';
  await auth.createUser({ uid, email, password: 'existing-password' });
  const profile = db.doc(`mentees/${uid}`);
  const oldMatch = db.doc('matches/atomic-legacy');
  const assignment = db.doc('mentorAssignments/atomic-mentor');
  const role = db.doc(`users/${uid}`);
  await role.create({ role: 'mentee' });
  await profile.create({ email, selectedMatchId: oldMatch.id, selectedMentorKey: assignment.id });
  await oldMatch.create({ menteeId: uid, mentorKey: assignment.id, rank: 1, decision: 'selected' });
  await assignment.create({ menteeUid: uid });
  const refs = [profile, oldMatch, assignment];
  const before = await db.getAll(...refs);

  const options = workbook('atomic-replacement', [row(email)]);
  const faultyDb = Object.create(db);
  faultyDb.runTransaction = (callback, options) => db.runTransaction(async transaction => {
    await callback(transaction);
    throw Object.assign(new Error('injected failure before commit'), { code: 'injected' });
  }, options);
  const failed = await runImport({ ...options, db: faultyDb });
  assert.deepEqual(failed.errors, [{ email, stage: 'Firestore import', code: 'injected' }]);
  assert.equal(failed.addedMatches, 0);
  for (const [index, doc] of (await db.getAll(...refs)).entries()) {
    assert.deepEqual(doc.data(), before[index].data());
    assert.ok(doc.updateTime.isEqual(before[index].updateTime));
  }
  assert.equal((await db.collection('matches').where('menteeId', '==', uid).get()).size, 1);

  const retry = await runImport(options);
  assert.deepEqual(retry.errors, []);
  assert.match(retry.conflicts[0].message, /protected selection/);
  assert.equal(retry.deletedMatches, 0);
  assert.equal(retry.addedMatches, 0);
  assert.equal(retry.resetSelections, 0);
  assert.equal(retry.resetAssignments, 0);
});

test('continue after a Firestore failure and safely retry the already-created account', async () => {
  const failed = row('firestore-failure@example.test');
  const healthy = row('healthy@example.test');
  const options = workbook('firestore-failure', [failed, healthy]);
  let calls = 0;
  const faultyDb = Object.create(db);
  faultyDb.runTransaction = (...args) => {
    if (++calls === 1) throw Object.assign(new Error('injected Firestore failure'), { code: 'unavailable' });
    return db.runTransaction(...args);
  };
  const result = await runImport({ ...options, db: faultyDb });
  assert.equal(result.errors.length, 1);
  assert.equal(result.createdUsers, 2);
  assert.equal(result.addedMatches, 1);
  const existing = await auth.getUserByEmail(failed.menteeEmail);
  const retry = await runImport(options);
  assert.deepEqual(retry.errors, []);
  assert.equal(retry.addedMatches, 1);
  assert.equal(retry.credentialsFile, undefined);
  assert.equal((await auth.getUserByEmail(failed.menteeEmail)).uid, existing.uid);
});

test('recover an account when Auth committed but the create response and lookup were lost', async () => {
  const candidate = row('auth-response-lost@example.test');
  const options = workbook('auth-response-lost', [candidate]);
  let calls = 0;
  const faultyAuth = {
    getUserByEmail(email) {
      if (++calls === 2) throw Object.assign(new Error('injected lookup failure'), { code: 'unavailable' });
      return auth.getUserByEmail(email);
    },
    async createUser(details) {
      await auth.createUser(details);
      throw Object.assign(new Error('injected lost response'), { code: 'unavailable' });
    }
  };
  const result = await runImport({ ...options, auth: faultyAuth });
  assert.equal(result.errors.length, 1);
  assert.equal(result.credentialsFile, undefined);
  const retry = await runImport(options);
  assert.deepEqual(retry.errors, []);
  assert.equal(retry.recoveredCredentials, 1);
  assert.equal(retry.createdUsers, 0);
  assert.equal(retry.addedMatches, 1);
  assert.match(fs.readFileSync(retry.credentialsFile, 'utf8'), /auth-response-lost@example\.test/);
  assert.equal((await runImport(options)).credentialsFile, undefined);
});

test('concurrent runs reuse the winning UID and add each match once', async () => {
  const email = 'concurrent@example.test';
  const first = workbook('concurrent-first', [row(email)]);
  const second = { ...first, output: path.join(root, 'concurrent-second') };
  const results = await Promise.all([runImport(first), runImport(second)]);
  assert.deepEqual(results.flatMap(result => result.errors), []);
  assert.equal(results.reduce((sum, result) => sum + result.createdUsers, 0), 1);
  assert.equal(results.reduce((sum, result) => sum + result.addedMatches, 0), 1);
  assert.equal(results.filter(result => result.credentialsFile).length, 1);
  const user = await auth.getUserByEmail(email);
  assert.equal((await db.collection('matches').where('menteeId', '==', user.uid).get()).size, 1);
});

test('concurrent replacements for an existing mentee commit one complete match set', async () => {
  const email = 'concurrent-replacements@example.test';
  const uid = 'concurrent-replacements';
  await auth.createUser({ uid, email, password: 'existing-password' });
  await db.doc(`users/${uid}`).create({ role: 'mentee' });
  await db.doc(`mentees/${uid}`).create({ email });
  const first = workbook('replacement-first', [
    { ...row(email, 'first-a@example.test'), matchScore: 90 },
    { ...row(email, 'first-b@example.test'), rank: 2, matchScore: 80 }
  ]);
  const second = workbook('replacement-second', [
    { ...row(email, 'second-a@example.test'), matchScore: 70 },
    { ...row(email, 'second-b@example.test'), rank: 2, matchScore: 60 }
  ]);
  const results = await Promise.all([runImport(first), runImport(second)]);
  assert.deepEqual(results.flatMap(result => result.errors), []);
  const matches = await db.collection('matches').where('menteeId', '==', uid).orderBy('rank').get();
  assert.equal(matches.size, 2);
  const scores = matches.docs.map(doc => doc.get('matchScore'));
  assert.deepEqual(scores, scores[0] === 90 ? [90, 80] : [70, 60]);
});

test('concurrent imports sharing one output directory publish credentials only once', async () => {
  const email = 'shared-directory@example.test';
  const options = workbook('shared-directory', [row(email)]);
  let arrivals = 0;
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  const wrappedDb = Object.create(db);
  wrappedDb.runTransaction = async (...args) => {
    // Both imports have observed the same pending credentials before export.
    if (++arrivals === 2) release();
    await ready;
    return db.runTransaction(...args);
  };
  const results = await Promise.all([
    runImport({ ...options, db: wrappedDb }),
    runImport({ ...options, db: wrappedDb })
  ]);
  assert.deepEqual(results.flatMap(result => result.errors), []);
  assert.equal(results.reduce((sum, result) => sum + result.createdUsers, 0), 1);
  assert.equal(results.reduce((sum, result) => sum + result.addedMatches, 0), 1);
  const csvFiles = fs.readdirSync(options.output).filter(file => file.endsWith('.csv'));
  assert.equal(csvFiles.length, 1);
  assert.equal(results.filter(result => result.credentialsFile).length, 1);
  const csv = fs.readFileSync(path.join(options.output, csvFiles[0]), 'utf8');
  assert.equal(csv.trim().split('\r\n').length, 2);
  assert.match(csv, /shared-directory@example\.test/);
});

test('recover the original credential export after interruption before publication', async t => {
  const email = 'before-publication@example.test';
  const options = workbook('before-publication', [row(email)]);
  const linkSync = fs.linkSync;
  const failure = t.mock.method(fs, 'linkSync', (source, dest) => {
    if (dest.endsWith('.csv')) throw Object.assign(new Error('injected failure'), { code: 'EIO' });
    return linkSync(source, dest);
  });
  const interrupted = await runImport(options);
  assert.deepEqual(interrupted.errors, [{ stage: 'Credentials export', code: 'EIO' }]);
  assert.equal(interrupted.credentialsFile, undefined);
  const manifest = fs.readdirSync(options.output).find(file => /^export-[a-f0-9-]+\.json$/.test(file));
  assert.ok(manifest);
  failure.mock.restore();

  const retry = await runImport(options);
  assert.deepEqual(retry.errors, []);
  assert.equal(retry.createdUsers, 0);
  assert.equal(retry.recoveredCredentials, 1);
  assert.equal(path.basename(retry.credentialsFile), manifest.replace('export-', 'credentials-').replace('.json', '.csv'));
});

test('an invalid reservation preserves the pending file and resumes the original export after recovery', () => {
  const output = path.join(root, 'invalid-reservation');
  fs.mkdirSync(output, { mode: 0o700 });
  const pending = 'pending-recovery.json';
  const pendingPath = path.join(output, pending);
  const reservation = { uid: 'reserved-user', email: 'reserved@example.test' };
  fs.writeFileSync(pendingPath, JSON.stringify(reservation), { mode: 0o600 });
  const candidates = [{ uid: reservation.uid, pending }];
  assert.throws(() => [...exportCredentials(output, candidates)], /UID, email and password are required/);
  assert.equal(fs.existsSync(pendingPath), true);
  assert.equal(fs.readdirSync(output).some(file => file.endsWith('.csv')), false);
  const manifest = fs.readdirSync(output).find(file => /^export-[a-f0-9-]+\.json$/.test(file));

  fs.writeFileSync(pendingPath, JSON.stringify({ ...reservation, password: 'fixture-secret' }));
  const [recovered] = [...exportCredentials(output, candidates)];
  assert.equal(path.basename(recovered), manifest.replace('export-', 'credentials-').replace('.json', '.csv'));
  assert.equal(fs.readFileSync(recovered, 'utf8'), 'name,email,cohort\r\n"","reserved@example.test",""\r\n');
  assert.equal(fs.existsSync(pendingPath), false);
});

test('resume cleanup after interruption immediately following CSV publication', async t => {
  const email = 'after-publication@example.test';
  const options = workbook('after-publication', [row(email)]);
  const unlinkSync = fs.unlinkSync;
  const failure = t.mock.method(fs, 'unlinkSync', file => {
    if (/pending-[a-f0-9]+\.json$/.test(file)) {
      throw Object.assign(new Error('injected failure'), { code: 'EIO' });
    }
    return unlinkSync(file);
  });
  const interrupted = await runImport(options);
  assert.deepEqual(interrupted.errors, [{ stage: 'Credentials export', code: 'EIO' }]);
  const original = fs.readdirSync(options.output).filter(file => file.endsWith('.csv'));
  assert.equal(original.length, 1);
  assert.equal(path.basename(interrupted.credentialsFile), original[0]);
  failure.mock.restore();

  const retry = await runImport(options);
  assert.deepEqual(retry.errors, []);
  assert.equal(retry.createdUsers, 0);
  assert.equal(retry.credentialsFile, undefined);
  assert.deepEqual(fs.readdirSync(options.output).filter(file => file.endsWith('.csv')), original);
  assert.equal(fs.readdirSync(options.output).some(file => file.startsWith('pending-')), false);
});

test('a newly imported mentee can redeem setup and complete the first app login under Firestore rules', async t => {
  const email = 'setup-flow@example.test';
  const mentorEmail = 'setup-flow-mentor@example.test';
  const result = await runImport(workbook('setup-flow', [row(email, mentorEmail)]));
  assert.deepEqual(result.errors, []);
  assert.equal(result.createdUsers, 1);
  const user = await auth.getUserByEmail(email);
  const [role, profile, mentor] = await db.getAll(
    db.doc(`users/${user.uid}`), db.doc(`mentees/${user.uid}`), db.doc(`adminMentors/${mentorKey(mentorEmail)}`)
  );
  assert.deepEqual(role.data(), { email, role: 'mentee' });
  assert.equal(profile.get('email'), email);
  assert.equal(profile.get('status'), 'active');
  assert.equal(mentor.exists, false);

  const client = initializeClient({ projectId: 'demo-mentor-import', apiKey: 'demo' }, 'imported-mentee-setup');
  t.after(() => deleteClient(client));
  const clientAuth = getClientAuth(client);
  connectAuthEmulator(clientAuth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`, { disableWarnings: true });
  const clientDb = getClientFirestore(client);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  connectFirestoreEmulator(clientDb, host, Number(port));

  const code = new URL(await auth.generatePasswordResetLink(email)).searchParams.get('oobCode');
  assert.equal(await verifyPasswordResetCode(clientAuth, code), email);
  const password = 'Setup-chosen8';
  await confirmPasswordReset(clientAuth, code, password);
  await assert.rejects(verifyPasswordResetCode(clientAuth, code), { code: 'auth/invalid-action-code' });
  const credential = await signInWithEmailAndPassword(clientAuth, email, password);
  assert.equal(credential.user.uid, user.uid);

  const roleRef = doc(clientDb, 'users', user.uid);
  await runTransaction(clientDb, async transaction => {
    const snapshot = await transaction.get(roleRef);
    assert.equal(snapshot.get('role'), 'mentee');
    assert.equal(snapshot.get('firstLoginAt'), undefined);
    transaction.update(roleRef, { firstLoginAt: serverTimestamp(), lastLoginAt: serverTimestamp() });
  });
  const recorded = (await getDocFromServer(roleRef)).data();
  assert.ok(recorded.firstLoginAt.isEqual(recorded.lastLoginAt));
  assert.equal((await getDocFromServer(roleRef)).get('email'), email);
  // The V1 importer is emulator-only. Simulate ownership backfill before reading through current rules.
  for (const match of (await db.collection('matches').where('menteeId', '==', user.uid).get()).docs) {
    await match.ref.update({ menteeUid: user.uid });
  }
  const matches = await getDocsFromServer(query(collection(clientDb, 'matches'), where('menteeUid', '==', user.uid)));
  assert.equal(matches.size, 1);
  assert.equal(matches.docs[0].get('mentorKey'), mentorKey(mentorEmail));
});

function workbookV2(label, mentees, mentors, matches, v3 = false) {
  const book = XLSX.utils.book_new();
  for (const [name, rows, headers] of [
    ['Mentees', mentees, ['menteeEmail', 'menteeName', 'cohort', 'menteePhone', 'menteeBioEn', 'menteeBioHe',
      'menteeProfessionalBackgroundEn', 'menteeProfessionalBackgroundHe', 'menteeGoalsEn', 'menteeGoalsHe',
      'menteeInterestsEn', 'menteeInterestsHe', 'menteeHobbiesEn', 'menteeHobbiesHe', 'menteeLanguages']],
    ['Mentors', mentors, ['mentorEmail', 'mentorName', 'mentorPhone', 'mentorBioEn', 'mentorBioHe',
      'mentorProfessionalBackgroundEn', 'mentorProfessionalBackgroundHe', 'mentorInterestsEn', 'mentorInterestsHe',
      'mentorHobbiesEn', 'mentorHobbiesHe', 'mentorLanguages', 'isActive']],
    ['Matches', matches, ['menteeEmail', 'mentorEmail', 'rank', 'matchScore', 'menteeReasonsEn', 'menteeReasonsHe',
      'mentorReasonsEn', 'mentorReasonsHe', ...(v3
        ? ['menteeMatchedAreasEn', 'menteeMatchedAreasHe', 'mentorMatchedAreasEn', 'mentorMatchedAreasHe']
        : ['matchedAreasEn', 'matchedAreasHe']), 'generatedAt']]
  ]) {
    const sheet = XLSX.utils.aoa_to_sheet([headers, ...rows.map(row => headers.map(key => row[key]))]);
    if (name === 'Matches') {
      for (let index = 0; index < rows.length; index++) sheet[`${v3 ? 'M' : 'K'}${index + 2}`].z = 'yyyy-mm-dd hh:mm:ss';
    }
    XLSX.utils.book_append_sheet(book, sheet, name);
  }
  const input = path.join(root, `${label}.xlsx`);
  XLSX.writeFile(book, input);
  return { input, secret, db, auth, output: path.join(root, label), newMatchOffset: '+02:00' };
}

function v2Recommendation(menteeEmail, mentorEmail, extra = {}) {
  return { menteeEmail, mentorEmail, rank: 1, matchScore: 87.45, generatedAt: 46000.5,
    menteeReasonsEn: '["Approved recommendation"]', menteeReasonsHe: '[]',
    mentorReasonsEn: '["Private explanation"]', matchedAreasEn: '[]', matchedAreasHe: '[]', ...extra };
}

test('V3 imports symmetric private detail views and keeps snapshots and Auth identities stable', async () => {
  const legacyInventory = () => Promise.all(['mentorSharedProfiles', 'menteeSharedMentorProfiles', 'mentorInvitations']
    .map(async name => (await db.collection(name).get()).docs.map(doc => [doc.id, doc.updateTime])));
  const beforeLegacy = await legacyInventory();
  const menteeEmail = 'v3-mentee@example.test';
  const mentorEmail = 'v3-mentor@example.test';
  const candidate = v2Recommendation(menteeEmail, mentorEmail, { mentorReasonsHe: '[]',
    menteeMatchedAreasEn: '["Mentee area"]', menteeMatchedAreasHe: '[]',
    mentorMatchedAreasEn: '["Mentor area"]', mentorMatchedAreasHe: '[]' });
  const make = (label, row) => workbookV2(label, [{ menteeEmail, menteePhone: '+12025550123' }],
    [{ mentorEmail, mentorPhone: '+12025550124' }], [row], true);
  const bad = await runImportV2({ ...make('v3-invalid', { ...candidate, mentorMatchedAreasHe: 'not-json' }), dryRun: true });
  assert.match(bad.errors.join(' '), /JSON array/);
  await assert.rejects(auth.getUserByEmail(menteeEmail), { code: 'auth/user-not-found' });
  const options = make('v3-valid', candidate);
  assert.equal((await runImportV2({ ...options, dryRun: true })).newMatches, 1);
  const applied = await runImportV2(options);
  assert.equal(applied.createdUsers, 2);
  const mentee = await auth.getUserByEmail(menteeEmail);
  const mentor = await auth.getUserByEmail(mentorEmail);
  const matches = await db.collection('matches').where('menteeUid', '==', mentee.uid).get();
  assert.equal(matches.size, 1);
  const [root] = matches.docs;
  assert.equal(root.get('reasons'), undefined);
  assert.equal(root.get('matchedAreas'), undefined);
  assert.equal(root.get('email'), undefined);
  assert.deepEqual((await root.ref.collection('menteeView').doc('details').get()).get('matchedAreasEn'), ['Mentee area']);
  assert.deepEqual((await root.ref.collection('mentorView').doc('details').get()).get('matchedAreasEn'), ['Mentor area']);
  assert.equal((await db.doc(`mentorProfiles/${mentor.uid}`).get()).get('phone'), '+12025550124');
  const operatorUid = 'v3-contact-operator';
  await auth.createUser({ uid: operatorUid, email: 'v3-contact-operator@example.test' });
  await db.doc(`users/${operatorUid}`).create({ role: 'admin', canApproveInvitations: true });
  const publication = await enrichCanonicalProfile({ db, auth, target: 'demo-mentor-import',
    operatorUid, uid: mentor.uid, subject: 'mentor', fields: ['email', 'phone'], workbook: loadV2Workbook(options.input) });
  assert.equal(publication.held, 0);
  assert.deepEqual(publication.preview.profiles[0].unchanged.sort(), ['email', 'phone']);

  assert.equal((await db.doc(`mentorProfiles/${mentor.uid}/recommendationAccess/${mentee.uid}`).get()).exists, false);
  assert.equal((await runImportV2(options)).firestoreWrites, 0);
  await assert.rejects(runImportV2(make('v3-conflict', { ...candidate, matchScore: 40 })), /existing rank or score differs/);
  assert.equal((await root.ref.get()).get('matchScore'), candidate.matchScore);
  assert.deepEqual(await legacyInventory(), beforeLegacy);
});

async function canonicalEnrichmentFixture(label, { assigned = true } = {}) {
  const prefix = `enrichment-${label}`;
  const menteeUid = `${prefix}-mentee`;
  const mentorUid = `${prefix}-mentor`;
  const operatorUid = `${prefix}-operator`;
  const menteeEmail = `${menteeUid}@example.test`;
  const mentorEmail = `${mentorUid}@example.test`;
  const key = mentorKey(mentorEmail);
  const matchId = `${prefix}-match`;
  const stamp = new Timestamp(1700000000, 456000);
  const menteeProfile = db.doc(`menteeProfiles/${menteeUid}`);
  const mentorProfile = db.doc(`mentorProfiles/${mentorUid}`);
  const menteeIntake = db.doc(`privateIntake/${menteeUid}`);
  const mentorIntake = db.doc(`privateIntake/${mentorUid}`);
  const match = db.doc(`matches/${matchId}`);
  const assignment = db.doc(`mentorAssignments/${key}`);
  const legacyMentee = db.doc(`mentees/${menteeUid}`);
  const legacyShared = db.doc(`mentorSharedProfiles/${key}`);
  const operator = db.doc(`users/${operatorUid}`);
  const { input } = workbookV2(prefix, [{
    menteeEmail, menteeName: 'Different workbook mentee', cohort: 'Pilot',
    menteeBioEn: 'Reviewed mentee biography', menteeGoalsEn: 'Practice interviewing',
    menteeLanguages: '["English","עברית"]', menteePhone: '+12025550110'
  }], [{
    mentorEmail, mentorName: 'Different workbook mentor', mentorBioEn: 'Reviewed mentor biography',
    mentorInterestsEn: '["Cycling","Design"]', mentorPhone: '+12025550111', isActive: true
  }], [v2Recommendation(menteeEmail, mentorEmail, { matchedAreasEn: '["Shared interest"]' })]);
  const workbook = loadV2Workbook(input);
  assert.deepEqual(workbook.errors, []);
  await Promise.all([
    auth.createUser({ uid: menteeUid, email: menteeEmail, password: 'existing-mentee-password' }),
    auth.createUser({ uid: mentorUid, email: mentorEmail, password: 'existing-mentor-password' }),
    auth.createUser({ uid: operatorUid, email: `${operatorUid}@example.test`, password: 'operator-password' })
  ]);

  const writes = db.batch();
  writes.create(operator, { role: 'admin', canApproveInvitations: true });
  writes.create(db.doc(`users/${menteeUid}`), { role: 'mentee', email: menteeEmail,
    ...(assigned ? { selection: { matchId, mentorKey: key } } : {}) });
  writes.create(db.doc(`users/${mentorUid}`), { role: 'mentor', email: mentorEmail, mentorKey: key });
  writes.create(db.doc(`mentorBindings/${key}`), { uid: mentorUid });
  writes.create(menteeProfile, { uid: menteeUid, firstName: 'Existing', lastName: 'Mentee', cohort: 'Pilot', summaryEn: '' });
  writes.create(mentorProfile, { uid: mentorUid, displayName: 'Existing Mentor', languages: ['English'] });
  writes.create(menteeIntake, { uid: menteeUid, role: 'mentee', cohort: 'Pilot',
    v2: { workbookHash: workbook.workbookHash, row: 2, fields: {
      menteeBioEn: 'Reviewed mentee biography', menteeGoalsEn: 'Practice interviewing',
      menteeLanguages: ['English', 'עברית'], menteePhone: '+12025550110'
    } } });
  writes.create(mentorIntake, { uid: mentorUid, role: 'mentor',
    v2: { workbookHash: workbook.workbookHash, row: 2, fields: {
      mentorBioEn: 'Reviewed mentor biography', mentorInterestsEn: ['Cycling', 'Design'],
      mentorPhone: '+12025550111', isActive: true
    } } });
  writes.create(match, { menteeId: menteeUid, menteeUid, mentorUid, mentorKey: key, rank: 1,
    matchScore: 87.45, generatedAt: stamp, decision: assigned ? 'selected' : 'pending', matchedAreas: { en: ['Shared interest'] } });
  if (assigned) {
    writes.create(assignment, { menteeUid, mentorUid, matchId, assignedAt: stamp });
    writes.create(legacyMentee, { selectedMatchId: matchId, selectedMentorKey: key, selectedAt: stamp, firstSelectionAt: stamp });
    writes.create(legacyShared, { menteeUid, mentorUid, assignedAt: stamp,
      displayName: 'Existing Mentee', sharedInterestsEn: 'Shared interest', approvedAt: stamp });
  }
  await writes.commit();

  return {
    options: { db, auth, target: 'demo-mentor-import', operatorUid, workbook },
    menteeUid, mentorUid, menteeProfile, mentorProfile, menteeIntake, operator, match, assignment, legacyShared,
    protectedRefs: [match, assignment, legacyMentee, legacyShared]
  };
}

async function assertDocumentsUnchanged(snapshots) {
  for (const before of snapshots) {
    const after = await before.ref.get();
    assert.deepEqual(after.data(), before.data(), before.ref.path);
    assert.ok(after.updateTime.isEqual(before.updateTime), before.ref.path);
  }
}

test('canonical enrichment: UID preview applies blank fields and preserves names and relationships', async () => {
  const fixture = await canonicalEnrichmentFixture('uid');
  const options = { ...fixture.options, uid: fixture.menteeUid, subject: 'mentee',
    fields: ['cohort', 'summaryEn', 'goalsEn', 'languages'] };
  const before = await db.getAll(fixture.menteeProfile, fixture.mentorProfile, ...fixture.protectedRefs);
  const reviewed = await enrichCanonicalProfile(options);
  assert.equal(reviewed.held, 0);
  const [profile] = reviewed.preview.profiles;
  assert.equal(profile.audience, 'approved-assigned-mentor');
  assert.deepEqual(profile.unchanged, ['cohort']);
  assert.deepEqual(profile.additions, {
    goalsEn: 'Practice interviewing', languages: ['English', 'עברית'], summaryEn: 'Reviewed mentee biography'
  });
  assert.match(profile.notices.join(' '), /existing canonical name is preserved/);
  await assertDocumentsUnchanged(before);
  await assert.rejects(enrichCanonicalProfile({ ...options, fields: ['phone'] }), /Canonical contact requires a verified V3 workbook/);
  await assert.rejects(enrichCanonicalProfile({ ...options, fields: ['matchReasonsEn'] }), /pair content/);
  assert.equal((await enrichCanonicalProfile({ ...options, confirmation: reviewed.hash })).profilesEnriched, 1);
  assert.deepEqual((await fixture.menteeProfile.get()).data(), { ...before[0].data(), ...profile.additions });
  await assertDocumentsUnchanged(before.slice(1));
});

test('canonical enrichment: an unassigned UID can enrich without creating a relationship or disclosure', async () => {
  const fixture = await canonicalEnrichmentFixture('unassigned', { assigned: false });
  const options = { ...fixture.options, uid: fixture.mentorUid, subject: 'mentor', fields: ['summaryEn'] };
  const match = await fixture.match.get();
  const reviewed = await enrichCanonicalProfile(options);
  assert.equal(reviewed.held, 0);
  assert.equal((await enrichCanonicalProfile({ ...options, confirmation: reviewed.hash })).profilesEnriched, 1);
  assert.equal((await fixture.mentorProfile.get()).get('summaryEn'), 'Reviewed mentor biography');
  assert.equal((await fixture.assignment.get()).exists, false);
  assert.equal((await fixture.legacyShared.get()).exists, false);
  assert.ok((await fixture.assignment.collection('disclosures').get()).empty);
  await assertDocumentsUnchanged([match]);
});

test('canonical enrichment: bulk commits both roles together and a fresh repeat is a no-op', async () => {
  const fixture = await canonicalEnrichmentFixture('bulk');
  const options = { ...fixture.options, bulk: true };
  const before = await db.getAll(fixture.menteeProfile, fixture.mentorProfile, ...fixture.protectedRefs);
  const reviewed = await enrichCanonicalProfile(options);
  assert.equal(reviewed.held, 0);
  assert.equal(reviewed.preview.profiles.length, 2);
  const [mentee, mentor] = reviewed.preview.profiles;
  assert.equal(mentee.uid, fixture.menteeUid);
  assert.equal(mentor.uid, fixture.mentorUid);
  assert.equal(mentor.audience, 'approved-assigned-mentee');
  assert.deepEqual(mentor.additions, { summaryEn: 'Reviewed mentor biography', interestsEn: 'Cycling\nDesign' });
  await assertDocumentsUnchanged(before);

  const applied = await enrichCanonicalProfile({ ...options, confirmation: reviewed.hash });
  assert.equal(applied.profilesReviewed, 2);
  assert.equal(applied.profilesEnriched, 2);
  const updated = await db.getAll(fixture.menteeProfile, fixture.mentorProfile);
  assert.ok(updated[0].updateTime.isEqual(updated[1].updateTime), 'Both profiles should share one commit timestamp');
  for (const [index, profile] of [mentee, mentor].entries()) {
    assert.deepEqual(updated[index].data(), { ...before[index].data(), ...profile.additions });
    assert.equal(updated[index].get('email'), undefined);
    assert.equal(updated[index].get('phone'), undefined);
    assert.equal(updated[index].get('isActive'), undefined);
  }
  await assertDocumentsUnchanged(before.slice(2));

  await assert.rejects(enrichCanonicalProfile({ ...options, confirmation: reviewed.hash }), /Confirmation differs/);
  const repeated = await enrichCanonicalProfile(options);
  assert.equal(repeated.held, 0);
  assert.ok(repeated.preview.profiles.every(profile => Object.keys(profile.additions).length === 0));
  assert.equal((await enrichCanonicalProfile({ ...options, confirmation: repeated.hash })).profilesEnriched, 0);
  await assertDocumentsUnchanged(updated);
});

test('canonical enrichment: workbook provenance and exact staged values must agree', async () => {
  const fixture = await canonicalEnrichmentFixture('provenance');
  const options = { ...fixture.options, uid: fixture.menteeUid, subject: 'mentee', fields: ['summaryEn'] };
  const before = await fixture.menteeProfile.get();
  await fixture.menteeIntake.update({ role: 'mentor' });
  const wrongRole = await enrichCanonicalProfile(options);
  assert.equal(wrongRole.held, 1);
  assert.match(wrongRole.preview.profiles[0].holds[0].reason, /does not match the Auth account/);
  await assert.rejects(enrichCanonicalProfile({ ...options, confirmation: wrongRole.hash }), /preview contains holds/);
  await fixture.menteeIntake.update({ role: 'mentee' });

  for (const [field, value] of [['v2.workbookHash', 'different-workbook'], ['v2.row', 9]]) {
    const original = (await fixture.menteeIntake.get()).get(field);
    await fixture.menteeIntake.update(field, value);
    const preview = await enrichCanonicalProfile(options);
    assert.equal(preview.held, 1);
    assert.match(preview.preview.profiles[0].holds[0].reason, /exact workbook and row/);
    await assert.rejects(enrichCanonicalProfile({ ...options, confirmation: preview.hash }), /preview contains holds/);
    await fixture.menteeIntake.update(field, original);
  }
  await fixture.menteeIntake.update('v2.fields.menteeBioEn', 'Different staged text');
  const preview = await enrichCanonicalProfile(options);
  assert.equal(preview.held, 1);
  assert.deepEqual(preview.preview.profiles[0].holds, [
    { field: 'summaryEn', reason: 'Workbook value differs from verified intake.' }
  ]);
  await assert.rejects(enrichCanonicalProfile({ ...options, confirmation: preview.hash }), /preview contains holds/);
  await assertDocumentsUnchanged([before]);
});

test('canonical enrichment: unauthorized, disabled or revoked operators cannot apply', async () => {
  const fixture = await canonicalEnrichmentFixture('operator');
  const options = { ...fixture.options, bulk: true };
  const { operatorUid } = options;
  const before = await db.getAll(fixture.menteeProfile, fixture.mentorProfile);
  const reviewed = await enrichCanonicalProfile(options);
  await assert.rejects(enrichCanonicalProfile({ ...options, operatorUid: fixture.menteeUid }), /lacks approval permission/);
  await fixture.operator.update({ canApproveInvitations: 'true' });
  await assert.rejects(enrichCanonicalProfile(options), /lacks approval permission/);
  await assert.rejects(enrichCanonicalProfile({ ...options, confirmation: reviewed.hash }), /lacks approval permission/);
  await fixture.operator.update({ canApproveInvitations: true });
  await auth.updateUser(operatorUid, { disabled: true });
  await assert.rejects(enrichCanonicalProfile(options), /Auth account is disabled/);
  await assert.rejects(enrichCanonicalProfile({ ...options, confirmation: reviewed.hash }), /Auth account is disabled/);
  await assertDocumentsUnchanged(before);
});

test('canonical enrichment: stale confirmations and one conflicting profile block the whole batch', async () => {
  const fixture = await canonicalEnrichmentFixture('conflict');
  const options = { ...fixture.options, bulk: true };
  const reviewed = await enrichCanonicalProfile(options);
  assert.equal(reviewed.held, 0);
  await fixture.mentorProfile.update({ displayName: 'Newly reviewed name' });
  const afterRename = await db.getAll(fixture.menteeProfile, fixture.mentorProfile, ...fixture.protectedRefs);
  const refreshed = await enrichCanonicalProfile(options);
  assert.equal(refreshed.held, 0);
  assert.notEqual(refreshed.hash, reviewed.hash);
  await assert.rejects(enrichCanonicalProfile({ ...options, confirmation: reviewed.hash }), /Confirmation differs/);
  await assertDocumentsUnchanged(afterRename);

  await fixture.mentorProfile.update({ summaryEn: 'Existing approved biography' });
  const afterConflict = await db.getAll(fixture.menteeProfile, fixture.mentorProfile, ...fixture.protectedRefs);
  const held = await enrichCanonicalProfile(options);
  assert.equal(held.held, 1);
  const [mentee, mentor] = held.preview.profiles;
  assert.equal(mentee.additions.summaryEn, 'Reviewed mentee biography');
  assert.deepEqual(mentor.holds, [{ field: 'summaryEn', reason: 'Existing canonical value differs. Preserve it.' }]);
  await assert.rejects(enrichCanonicalProfile({ ...options, confirmation: held.hash }), /preview contains holds/);
  await assertDocumentsUnchanged(afterConflict);
});

test('V2 checks the entire workbook before provisioning, including cross-role and late row errors', async () => {
  const menteeEmail = 'v2-invalid-mentee@example.test';
  const mentorEmail = 'v2-invalid-mentor@example.test';
  const options = workbookV2('v2-invalid',
    [{ menteeEmail }], [{ mentorEmail }, { mentorEmail: menteeEmail.toUpperCase() }],
    [v2Recommendation(menteeEmail, mentorEmail), v2Recommendation(menteeEmail, menteeEmail, { rank: 9 })]);
  const result = await runImportV2(options);
  assert.ok(result.errors.some(error => error.includes('also appears in Mentors')));
  assert.ok(result.errors.some(error => error.includes('Invalid rank')));
  await assert.rejects(auth.getUserByEmail(menteeEmail), { code: 'auth/user-not-found' });
  await assert.rejects(auth.getUserByEmail(mentorEmail), { code: 'auth/user-not-found' });
  assert.equal(fs.existsSync(options.output), false);
});

test('V2 preserves an assignment-protected set, replaces unselected recommendations and reruns without writes', async () => {
  const protectedUid = 'v2-assigned';
  const assignedEmail = 'v2-assigned@example.test';
  const newEmail = 'v2-new@example.test';
  const mentorEmail = 'v2-mentor@example.test';
  const alternateMentorEmail = 'v2-alternate@example.test';
  const key = 'v2-existing-opaque-key';
  const mentorUid = 'v2-existing-mentor';
  const protectedMatchId = 'v2-protected-match';
  const mentorRole = db.doc(`users/${mentorUid}`);
  // Firestore stores timestamps at microsecond precision.
  const assignedAt = new Timestamp(1700000000, 456000);
  const assignmentRef = db.doc(`mentorAssignments/${key}`);
  await auth.createUser({ uid: protectedUid, email: assignedEmail, password: 'original-v2-password' });
  await auth.createUser({ uid: mentorUid, email: mentorEmail, password: 'original-mentor-password' });
  await Promise.all([
    mentorRole.create({ role: 'mentor', email: mentorEmail, mentorKey: key }),
    db.doc(`users/${protectedUid}`).create({
      email: assignedEmail, role: 'mentee', selection: { matchId: protectedMatchId, mentorKey: key }
    }),
    db.doc(`mentees/${protectedUid}`).create({ email: assignedEmail, cohort: 'מחזור ט', firstName: 'Original' }),
    db.doc(`menteeProfiles/${protectedUid}`).create({ uid: protectedUid, cohort: 'מחזור ט', firstName: 'Original' }),
    assignmentRef.create({ menteeUid: protectedUid, mentorUid, matchId: protectedMatchId, assignedAt }),
    db.doc(`adminMentors/${key}`).create({ mentorEmail, mentorFullName: 'Original Mentor' }),
    db.doc('matches/v2-protected-match').create({
      menteeId: protectedUid, menteeUid: protectedUid, mentorUid, mentorKey: key, rank: 4,
      matchScore: 73.25, generatedAt: assignedAt, decision: 'selected'
    })
  ]);
  const before = (await db.doc('matches/v2-protected-match').get()).data();
  const priorAssignment = await assignmentRef.get();
  const protectedRoles = await db.getAll(mentorRole, db.doc(`users/${protectedUid}`));
  assert.ok(priorAssignment.get('assignedAt').isEqual(assignedAt));
  const options = workbookV2('v2-import', [
    { menteeEmail: assignedEmail.toUpperCase(), menteeName: 'Workbook Name', menteeBioEn: 'Private intake' },
    { menteeEmail: newEmail, menteeName: 'New Mentee' }
  ], [{ mentorEmail, mentorBioEn: 'Unpublished biography' }, { mentorEmail: alternateMentorEmail }], [
    v2Recommendation(assignedEmail, mentorEmail),
    v2Recommendation(assignedEmail, alternateMentorEmail, { rank: 2 }),
    v2Recommendation(newEmail, mentorEmail)
  ]);
  const preview = await runImportV2({ ...options, dryRun: true });
  assert.equal(preview.protectedMentees, 1);
  assert.equal(preview.newMatches, 1);
  assert.equal(fs.existsSync(options.output), false);
  await assert.rejects(auth.getUserByEmail(newEmail), { code: 'auth/user-not-found' });

  const applied = await runImportV2(options);
  assert.equal(applied.createdUsers, 2);
  assert.equal(applied.newMatches, 1);
  assert.equal(applied.credentialsFiles.length, 1);
  const [csvPath] = applied.credentialsFiles;
  assert.equal(fs.statSync(csvPath).mode & 0o777, 0o600);
  assert.deepEqual(fs.readFileSync(csvPath, 'utf8').trim().split('\r\n').sort(), [
    'name,email,cohort', `"New Mentee","${newEmail}",""`, `"","${alternateMentorEmail}",""`
  ].sort());
  const newUid = (await auth.getUserByEmail(newEmail)).uid;
  assert.equal((await auth.getUserByEmail(mentorEmail)).uid, mentorUid);
  const alternateUid = (await auth.getUserByEmail(alternateMentorEmail)).uid;
  const alternateRole = await db.doc(`users/${alternateUid}`).get();
  assert.equal(alternateRole.get('email'), alternateMentorEmail);
  assert.equal(alternateRole.get('mentorKey'), mentorKey(alternateMentorEmail));
  assert.equal((await db.doc(`adminMentors/${alternateRole.get('mentorKey')}`).get()).exists, false);
  assert.equal((await db.doc(`users/${mentorUid}`).get()).get('role'), 'mentor');
  assert.equal((await db.doc(`users/${mentorUid}`).get()).get('mentorKey'), key);
  assert.deepEqual((await db.doc('matches/v2-protected-match').get()).data(), before);
  const afterAssignment = await assignmentRef.get();
  assert.ok(afterAssignment.get('assignedAt').isEqual(assignedAt));
  assert.deepEqual(afterAssignment.data(), priorAssignment.data());
  assert.ok(afterAssignment.updateTime.isEqual(priorAssignment.updateTime));
  assert.equal((await db.doc(`menteeProfiles/${protectedUid}`).get()).get('firstName'), 'Original');
  assert.equal((await db.doc(`privateIntake/${protectedUid}`).get()).get('v2.fields.menteeBioEn'), 'Private intake');
  assert.deepEqual((await db.doc(`privateIntake/${mentorUid}/matchReasons/v2-protected-match`).get()).get('reasons.en'),
    ['Private explanation']);
  const newId = digest(JSON.stringify([newUid, key]));
  const created = (await db.doc(`matches/${newId}`).get()).data();
  assert.equal(created.menteeUid, newUid);
  assert.equal(created.mentorUid, mentorUid);
  assert.equal(created.mentorReasons, undefined);
  assert.deepEqual(created.mentorBio, {});
  const repeat = await runImportV2(options);
  assert.equal(repeat.firestoreWrites, 0);
  assert.deepEqual(repeat.credentialsFiles, []);

  const changedOptions = workbookV2('v2-replacement', [{ menteeEmail: newEmail }],
    [{ mentorEmail: alternateMentorEmail }], [v2Recommendation(newEmail, alternateMentorEmail)]);
  const replaced = await runImportV2(changedOptions);
  assert.equal(replaced.removedMatches, 1);
  assert.equal(replaced.newMatches, 1);
  assert.equal((await db.doc(`matches/${newId}`).get()).exists, false);
  assert.deepEqual((await db.doc('matches/v2-protected-match').get()).data(), before);
  assert.ok((await assignmentRef.get()).updateTime.isEqual(priorAssignment.updateTime));
  const protectedMatches = await db.collection('matches').where('menteeId', '==', protectedUid).get();
  assert.deepEqual(protectedMatches.docs.map(match => match.id), ['v2-protected-match']);
  await assertDocumentsUnchanged(protectedRoles);
  await assertCanSignIn(mentorEmail, 'original-mentor-password');
  await assertCanSignIn(assignedEmail, 'original-v2-password');
});

test('shared-profile backfill adds only absent fields that agree with approved legacy and workbook data', async () => {
  const { menteeUid, menteeProfile, assignment, legacyShared, options, protectedRefs } =
    await canonicalEnrichmentFixture('shared-profile-parity-backfill');
  const input = { ...options, uid: menteeUid, subject: 'mentee',
    fields: ['goalsEn'], parityMentorKey: assignment.id };
  await assert.rejects(enrichCanonicalProfile({ ...input, target: 'non-demo' }), /demo emulator/);
  const missingLegacy = await enrichCanonicalProfile(input);
  assert.equal(missingLegacy.held, 1);
  await legacyShared.update({ goalsEn: 'Practice interviewing' });
  const ready = await enrichCanonicalProfile(input);
  assert.equal(ready.held, 0);
  assert.deepEqual(ready.preview.profiles[0].additions, { goalsEn: 'Practice interviewing' });
  await menteeProfile.update({ goalsEn: 'Existing goal' });
  await assert.rejects(enrichCanonicalProfile({ ...input, confirmation: ready.hash }), /Confirmation differs/);
  assert.equal((await menteeProfile.get()).get('goalsEn'), 'Existing goal');
  await menteeProfile.update({ goalsEn: FieldValue.delete() });
  const before = await db.getAll(...protectedRefs);
  const fresh = await enrichCanonicalProfile(input);
  await enrichCanonicalProfile({ ...input, confirmation: fresh.hash });
  assert.equal((await menteeProfile.get()).get('goalsEn'), 'Practice interviewing');
  await assertDocumentsUnchanged(before);
});

test('consented shared interests publish to the assigned mentor without rewriting the legacy projection', async () => {
  const { assignment, match, menteeUid, mentorUid, options, protectedRefs } =
    await canonicalEnrichmentFixture('shared-interests-disclosure');
  const { workbook, ...canonicalOptions } = options;
  const disclosure = assignment.collection('disclosures').doc(mentorUid);
  const stamp = (await assignment.get()).get('assignedAt');
  await disclosure.create({ assignedAt: stamp, matchId: match.id, approvedAt: stamp,
    email: (await auth.getUser(menteeUid)).email, matchReasonsEn: 'Previously approved reason' });
  const input = { ...canonicalOptions, mentorKey: assignment.id, subject: 'mentee', disclosureOnly: true,
    fields: ['sharedInterestsEn'], consentRef: 'synthetic-interest-approval' };
  const before = await db.getAll(...protectedRefs);
  await assert.rejects(publishAssignmentProfile({ ...input, consentRef: '' }), /Record a consent reference/);
  const { hash } = await publishAssignmentProfile(input);
  await assert.rejects(publishAssignmentProfile({ ...input, confirmation: 'stale' }), /Approval hash differs/);
  assert.equal((await disclosure.get()).get('sharedInterestsEn'), undefined);
  await publishAssignmentProfile({ ...input, confirmation: hash });
  assert.equal((await disclosure.get()).get('sharedInterestsEn'), 'Shared interest');
  const contact = { ...canonicalOptions, mentorKey: assignment.id, subject: 'mentee', workbook, fields: ['phone'] };
  const contactPreview = await publishAssignmentProfile(contact);
  await publishAssignmentProfile({ ...contact, confirmation: contactPreview.hash });
  const saved = await disclosure.get();
  assert.equal(saved.get('sharedInterestsEn'), 'Shared interest');
  assert.equal(saved.get('matchReasonsEn'), 'Previously approved reason');
  assert.equal(saved.get('email'), (await auth.getUser(menteeUid)).email);
  assert.equal((await assignment.collection('disclosures').doc(menteeUid).get()).exists, false);
  await assertDocumentsUnchanged(before);
});

test('assignment publication checks the canonical lock and preserves the selected relationship', async () => {
  const fixture = await canonicalEnrichmentFixture('publish-canonical-lock');
  const { match, assignment, mentorUid, menteeUid, options } = fixture;
  const key = assignment.id;
  const input = { db, auth, target: options.target, operatorUid: options.operatorUid, mentorKey: key, subject: 'mentor',
    fields: ['email', 'summaryEn'], consentRef: 'synthetic-approved-fixture' };
  const user = db.doc(`users/${menteeUid}`);
  await user.update({ 'selection.matchId': 'different-match' });
  await assert.rejects(publishAssignmentProfile(input), /current selection/);
  await user.update({ 'selection.matchId': match.id });
  const before = await db.getAll(match, assignment);
  const { hash } = await publishAssignmentProfile(input);
  await assert.rejects(publishAssignmentProfile({ ...input, confirmation: 'wrong' }), /Approval hash differs/);
  await publishAssignmentProfile({ ...input, confirmation: hash });
  const projection = await db.doc(`menteeSharedMentorProfiles/${key}`).get();
  assert.equal(projection.get('summaryEn'), 'Reviewed mentor biography');
  assert.equal(projection.get('phone'), undefined);
  await assertDocumentsUnchanged(before);
});

test('canonical metadata backfill rejects stale confirmations, preserves timestamps and reruns cleanly', async () => {
  const projectId = 'demo-canonical-mentee-metadata';
  const app = initializeApp({ projectId }, projectId);
  try {
    const firestore = getFirestore(app);
    const uid = 'backfill-mentee';
    const email = 'backfill-mentee@example.test';
    await getAuth(app).createUser({ uid, email });
    const createdAt = new Timestamp(1_700_000_000, 123_456_000);
    const firstSelectionAt = new Timestamp(1_700_000_100, 456_789_000);
    const user = firestore.doc(`users/${uid}`);
    const legacy = firestore.doc(`mentees/${uid}`);
    const match = firestore.doc('matches/backfill-match');
    const assignment = firestore.doc('mentorAssignments/backfill-mentor');
    const selection = { matchId: match.id, mentorKey: assignment.id };
    const batch = firestore.batch();
    batch.create(user, { role: 'mentee', email, selection });
    batch.create(legacy, { email, status: 'active', createdAt, firstSelectionAt, feedbackActionCount: 3 });
    batch.create(match, { menteeId: uid, menteeUid: uid, mentorKey: assignment.id, decision: 'selected' });
    batch.create(assignment, { menteeUid: uid, matchId: match.id, assignedAt: firstSelectionAt });
    await batch.commit();
    const before = await firestore.getAll(legacy, match, assignment);
    const command = async (...args) => JSON.parse((await execute(process.execPath,
      ['scripts/migration-mentee-metadata.mjs', '--emulator', ...args],
      { env: { ...process.env, GCLOUD_PROJECT: projectId } })).stdout);
    const preview = await command('--dry-run');
    assert.equal(preview.fields, 4);
    assert.deepEqual(preview.holds, []);
    await user.update({ createdAt });
    await assert.rejects(command('--confirm', preview.confirmation), /Apply blocked/);
    assert.equal((await user.get()).get('firstSelectionAt'), undefined);
    const fresh = await command('--dry-run');
    await command('--confirm', fresh.confirmation);
    const account = await user.get();
    assert.deepEqual(account.get('selection'), selection);
    assert.ok(account.get('createdAt').isEqual(createdAt));
    assert.ok(account.get('firstSelectionAt').isEqual(firstSelectionAt));
    assert.equal(account.get('feedbackActionCount'), 3);
    const repeated = await command('--dry-run');
    assert.equal(repeated.fields, 0);
    assert.deepEqual(repeated.holds, []);
    await assertDocumentsUnchanged(before);
  } finally {
    await deleteApp(app);
  }
});

test('V3 view migration preserves source records and can be rerun without changes', async () => {
  const projectId = 'demo-v3-view-backfill';
  const app = initializeApp({ projectId }, projectId);
  const env = { ...process.env, GCLOUD_PROJECT: projectId };
  const command = async (script, ...args) => (await execute(process.execPath,
    [`scripts/${script}.mjs`, '--emulator', ...args], { env })).stdout;
  let artifactRoot;
  try {
    const firestore = getFirestore(app);
    for (const role of ['mentee', 'mentor']) await getAuth(app).createUser({ uid: role, email: `${role}@example.test` });
    const match = firestore.doc('matches/historical');
    const assignment = firestore.doc('mentorAssignments/key');
    const source = firestore.doc('privateIntake/mentor/matchReasons/historical');
    const evidence = assignment.collection('disclosures').doc('mentor');
    const assignedAt = new Timestamp(1_700_000_000, 123_456_000);
    const batch = firestore.batch();
    batch.create(firestore.doc('users/mentee'), { role: 'mentee', email: 'mentee@example.test',
      selection: { matchId: match.id, mentorKey: assignment.id } });
    batch.create(firestore.doc('users/mentor'), { role: 'mentor', email: 'mentor@example.test', mentorKey: assignment.id });
    batch.create(match, { menteeUid: 'mentee', mentorUid: 'mentor', mentorKey: assignment.id,
      decision: 'selected', rank: 2, matchScore: 92.5, generatedAt: assignedAt,
      reasons: { en: ['Mentee reason'] }, matchedAreas: { he: ['תחום למשתתף'] } });
    batch.create(assignment, { menteeUid: 'mentee', mentorUid: 'mentor', matchId: match.id, assignedAt });
    batch.create(source, { menteeUid: 'mentee', mentorUid: 'mentor', matchId: match.id, reasons: { he: ['סיבה למנטור'] } });
    batch.create(evidence, { matchId: match.id, assignedAt, approvedAt: assignedAt, sharedInterestsEn: 'Mentor connection' });
    await batch.commit();
    const before = await firestore.getAll(match, assignment, source, evidence);
    const backup = (await command('migration-recovery', '--backup')).match(/Backup complete: (.+) \(/)[1];
    artifactRoot = path.dirname(backup);
    const preview = JSON.parse(await command('migrate-match-views-v3', '--dry-run', '--backup', backup));
    assert.deepEqual(preview.holds, []);
    assert.equal(preview.viewsToFill, 2);
    await assert.rejects(command('migrate-match-views-v3', '--confirm', '0'.repeat(64), '--backup', backup, '--writers-paused'), /Backfill blocked/);
    await command('migrate-match-views-v3', '--confirm', preview.confirmation, '--backup', backup, '--writers-paused');
    assert.deepEqual((await match.collection('menteeView').doc('details').get()).data(),
      { reasonsEn: ['Mentee reason'], matchedAreasHe: ['תחום למשתתף'] });
    assert.deepEqual((await match.collection('mentorView').doc('details').get()).data(),
      { reasonsHe: ['סיבה למנטור'], matchedAreasEn: ['Mentor connection'] });
    assert.equal(JSON.parse(await command('migrate-match-views-v3', '--dry-run')).viewsToFill, 0);
    await assertDocumentsUnchanged(before);
  } finally {
    await deleteApp(app);
    if (artifactRoot && path.basename(artifactRoot).startsWith(projectId + '-emulators-')) {
      fs.rmSync(artifactRoot, { recursive: true, force: true });
    }
  }
});

test('historical mentor retirement removes only reviewed aliases before archiving mentor status', async () => {
  const projectId = 'demo-historical-mentor-retirement';
  const app = initializeApp({ projectId }, projectId);
  const env = { ...process.env, GCLOUD_PROJECT: projectId };
  const command = async (script, ...args) => (await execute(process.execPath,
    [`scripts/${script}.mjs`, '--emulator', ...args], { env })).stdout;
  let artifactRoot;
  try {
    const firestore = getFirestore(app);
    const auth = getAuth(app);
    for (const role of ['mentee', 'mentor']) await auth.createUser({ uid: role, email: `${role}@example.test` });
    const match = firestore.doc('matches/retained-match');
    const assignment = firestore.doc('mentorAssignments/mentor-key');
    const oldMentor = firestore.doc('mentors/historical-id');
    const stamp = new Timestamp(1_700_000_000, 123_456_000);
    const canonical = { menteeUid: 'mentee', mentorUid: 'mentor', mentorKey: 'mentor-key',
      matchScore: 74.5, rank: 1, decision: 'selected', generatedAt: stamp };
    const batch = firestore.batch();
    batch.create(firestore.doc('users/mentee'), { role: 'mentee', email: 'mentee@example.test',
      selection: { matchId: match.id, mentorKey: assignment.id } });
    batch.create(firestore.doc('users/mentor'), { role: 'mentor', email: 'mentor@example.test', mentorKey: assignment.id });
    batch.create(match, { ...canonical, menteeId: 'mentee', mentorId: oldMentor.id });
    batch.create(assignment, { menteeUid: 'mentee', mentorUid: 'mentor', matchId: match.id, assignedAt: stamp });
    batch.create(oldMentor, { status: 'historical' });
    await batch.commit();
    const protectedDocs = await firestore.getAll(assignment, firestore.doc('users/mentee'));
    const backup = async () => {
      const directory = (await command('migration-recovery', '--backup')).match(/Backup complete: (.+) \(/)[1];
      artifactRoot = path.dirname(directory);
      return directory;
    };
    const baseline = await backup();
    await assert.rejects(command('retire-legacy-firestore', '--dry-run', '--scope', 'matches', '--backup', baseline),
      error => /acknowledge the historical alias archive/.test(error.stdout));
    await assert.rejects(command('retire-legacy-firestore', '--dry-run', '--scope', 'mentors', '--backup', baseline,
      '--archive-historical'), error => /still references this historical mentor/.test(error.stdout));
    const changes = ['--scope', 'matches', '--backup', baseline, '--archive-historical'];
    const preview = JSON.parse(await command('retire-legacy-firestore', '--dry-run', ...changes));
    assert.deepEqual(preview.holds, []);
    await command('retire-legacy-firestore', '--apply', ...changes, '--confirm', preview.confirmation,
      '--writers-paused', '--consumers-retired');
    assert.deepEqual((await match.get()).data(), canonical);
    await assertDocumentsUnchanged(protectedDocs);
    const mentorChanges = ['--scope', 'mentors', '--backup', await backup(), '--archive-historical'];
    const reviewed = JSON.parse(await command('retire-legacy-firestore', '--dry-run', ...mentorChanges));
    await command('retire-legacy-firestore', '--apply', ...mentorChanges, '--confirm', reviewed.confirmation,
      '--writers-paused', '--consumers-retired');
    assert.equal((await oldMentor.get()).exists, false);
    assert.deepEqual((await match.get()).data(), canonical);
  } finally {
    await deleteApp(app);
    if (artifactRoot && path.basename(artifactRoot).startsWith(projectId + '-emulators-')) {
      fs.rmSync(artifactRoot, { recursive: true, force: true });
    }
  }
});

test('root-details retirement and recovery enforce exact parity and preserve protected documents', async t => {
  const projectId = 'demo-root-details-' + process.pid;
  const fixture = initializeApp({ projectId }, projectId);
  const store = getFirestore(fixture);
  const env = { ...process.env, GCLOUD_PROJECT: projectId };
  const command = async (script, ...args) => (await execute(process.execPath,
    [`scripts/${script}.mjs`, '--emulator', ...args], { env })).stdout;
  const retire = (directory, ...args) => command('retire-legacy-firestore', '--scope', 'root-details',
    '--backup', directory, ...args);
  const restore = (directory, ...args) => command('migration-recovery', '--restore-root-details', directory, ...args);
  const apply = hash => ['--apply', '--confirm', hash, '--writers-paused', '--consumers-retired'];
  const rollback = hash => ['--apply', '--confirm', hash, '--writers-paused'];
  let artifactRoot;
  async function backup() {
    const dir = (await command('migration-recovery', '--backup')).match(/Backup complete: (.+) \(/)[1];
    artifactRoot = path.dirname(dir);
    return dir;
  }
  try {
    const batch = store.batch();
    const reason = { en: ['first', 'second'], he: ['א', 'ב'] };
    const areas = { en: ['career'], he: ['קריירה'] };
    const detail = { reasonsEn: reason.en, reasonsHe: reason.he, matchedAreasEn: areas.en, matchedAreasHe: areas.he };
    const assignment = store.doc('mentorAssignments/key0');
    const lock = store.doc('users/mentee0');
    const mentorView = store.doc('matches/m0/mentorView/details');
    const menteeView = store.doc('matches/m0/menteeView/details');
    const roots = [];
    for (let i = 0; i < 72; i++) {
      const ref = store.doc('matches/m' + i);
      roots.push(ref);
      const owner = { mentorKey: 'key' + i, mentorUid: 'mentor' + i, menteeUid: 'mentee' + i };
      batch.create(store.doc('users/' + owner.mentorUid), { role: 'mentor', mentorKey: owner.mentorKey });
      batch.create(store.doc('users/' + owner.menteeUid), { role: 'mentee',
        ...(i === 0 ? { selection: { matchId: ref.id, mentorKey: owner.mentorKey } } : {}) });
      if (i === 0) batch.create(assignment, { ...owner, matchId: ref.id, assignedAt: Timestamp.fromMillis(1000) });
      batch.create(ref, { ...owner, decision: i === 0 ? 'selected' : 'pending', rank: 1, matchScore: 93,
        ...(i === 71 ? {} : i === 70 ? { reasons: {}, matchedAreas: {} } : { reasons: reason, matchedAreas: areas }) });
      if (i !== 70) batch.create(ref.collection('menteeView').doc('details'), detail);
    }
    batch.create(mentorView, { reasonsEn: ['mentor only'] });
    await batch.commit();
    const directory = await backup();
    const original = await store.getAll(...roots);
    const protectedDocs = await store.getAll(assignment, lock, mentorView, menteeView, roots[71]);

    await t.test('rejects incomplete, expired, corrupted and unequal archives', async () => {
      const invalid = async (edit, pattern) => {
        const dir = fs.mkdtempSync(path.join(root, 'root-details-'));
        for (const name of ['manifest.json', 'firestore.json', 'auth-metadata.json']) {
          fs.copyFileSync(path.join(directory, name), path.join(dir, name));
        }
        const manifestFile = path.join(dir, 'manifest.json');
        const dataFile = path.join(dir, 'firestore.json');
        const manifest = JSON.parse(fs.readFileSync(manifestFile));
        const data = JSON.parse(fs.readFileSync(dataFile));
        const fields = name => data.documents.find(doc => doc.path === name).data.fields;
        edit(fields, manifest);
        fs.writeFileSync(dataFile, JSON.stringify(data));
        manifest.checksums['firestore.json'] = digest(fs.readFileSync(dataFile));
        fs.writeFileSync(manifestFile, JSON.stringify(manifest));
        await assert.rejects(retire(dir, '--dry-run'), pattern);
      };
      await invalid(fields => {
        delete fields('matches/m1').reasons;
        delete fields('matches/m1').matchedAreas;
      }, /71 paired roots/);
      await invalid(fields => { delete fields('matches/m0').reasons; }, /Both legacy fields/);
      await invalid(fields => { fields(menteeView.path).reasonsHe.values.reverse(); }, /unequal bilingual/);
      await invalid((_, manifest) => { manifest.startedAt = new Date(0).toISOString(); }, /fresh backup/);
      await invalid((_, manifest) => { manifest.checksums['auth-metadata.json'] = 'bad'; }, /checksum mismatch/);
    });

    const preview = JSON.parse(await retire(directory, '--dry-run'));
    assert.deepEqual([preview.documents, preview.fields, preview.empty], [71, 142, 1]);
    await assert.rejects(retire(directory, ...apply('0'.repeat(64))), /reviewed preview/);
    await assert.rejects(retire(directory, ...apply(preview.confirmation).slice(0, -1)), /consumers-retired/);
    await assert.rejects(retire(directory, '--apply', '--confirm', preview.confirmation, '--consumers-retired'), /writers-paused/);
    await assertDocumentsUnchanged(original);
    await retire(directory, ...apply(preview.confirmation));
    for (const doc of await store.getAll(...roots)) {
      const { reasons, matchedAreas, ...remaining } = original.find(item => item.id === doc.id).data();
      assert.deepEqual(doc.data(), remaining);
    }
    await assertDocumentsUnchanged(protectedDocs);
    const recovery = JSON.parse(await restore(directory, '--dry-run'));
    await assert.rejects(restore(directory, '--apply', '--confirm', recovery.confirmation), /writers-paused/);
    assert.notEqual(recovery.confirmation, preview.confirmation);
    await assert.rejects(restore(directory, ...rollback(preview.confirmation)), /reviewed preview/);
    await restore(directory, ...rollback(recovery.confirmation));
    for (const doc of await store.getAll(...roots)) {
      assert.deepEqual(doc.data(), original.find(item => item.id === doc.id).data());
    }
    await assertDocumentsUnchanged(protectedDocs);
    await assert.rejects(restore(directory, ...rollback(recovery.confirmation)), /version differs/);

    await t.test('blocks changed views before deletion and concurrent root edits before recovery', async () => {
      const lockValue = (await lock.get()).data();
      await lock.update({ selection: FieldValue.delete() });
      const inconsistent = await backup();
      await assert.rejects(retire(inconsistent, '--dry-run'), /assignment and selected match counts/);
      await lock.set(lockValue);
      const stale = await backup();
      const reviewed = JSON.parse(await retire(stale, '--dry-run'));
      await mentorView.update({ reasonsEn: ['changed mentor content'] });
      await assert.rejects(retire(stale, ...apply(reviewed.confirmation)), /version differs/);
      assert.deepEqual((await roots[0].get()).data(), original.find(item => item.id === 'm0').data());
      const fresh = await backup();
      const approved = JSON.parse(await retire(fresh, '--dry-run'));
      await retire(fresh, ...apply(approved.confirmation));
      const undo = JSON.parse(await restore(fresh, '--dry-run'));
      await roots[1].update({ reasons: { en: ['new content'] } });
      await assert.rejects(restore(fresh, ...rollback(undo.confirmation)), /version differs/);
      assert.deepEqual((await roots[1].get()).get('reasons'), { en: ['new content'] });
      assert.equal((await roots[0].get()).get('matchedAreas'), undefined);
    });
  } finally {
    await deleteApp(fixture);
    if (artifactRoot && path.basename(artifactRoot).startsWith(projectId + '-emulators-')) {
      fs.rmSync(artifactRoot, { recursive: true, force: true });
    }
  }
});

test('recommendationAccess retirement and recovery require 71 exact childless canonical lookups', async () => {
  const projectId = 'demo-lookups-' + process.pid;
  const fixture = initializeApp({ projectId }, projectId);
  const store = getFirestore(fixture);
  const env = { ...process.env, GCLOUD_PROJECT: projectId };
  const command = async (script, ...args) => (await execute(process.execPath,
    [`scripts/${script}.mjs`, '--emulator', ...args], { env })).stdout;
  let artifactRoot;
  async function backup() {
    const dir = (await command('migration-recovery', '--backup')).match(/Backup complete: (.+) \(/)[1];
    artifactRoot = path.dirname(dir);
    return dir;
  }
  const retire = (dir, ...args) => command('retire-legacy-firestore', '--scope', 'recommendationAccess', '--backup', dir, ...args);
  const recover = (dir, ...args) => command('migration-recovery', '--restore-recommendation-access', dir, ...args);
  const apply = hash => ['--apply', '--writers-paused', '--confirm', hash];
  try {
    const batch = store.batch();
    const lookups = [];
    const accounts = [];
    for (let i = 0; i < 72; i++) {
      const role = i ? 'mentee' : 'mentor';
      const uid = 'u' + i;
      const email = uid + '@example.test';
      accounts.push({ uid, email });
      batch.create(store.doc('users/' + uid), { role, email, ...(i === 0 ? { mentorKey: 'key' } : {}),
        ...(i === 1 ? { selection: { mentorKey: 'key', matchId: 'm1' } } : {}) });
      batch.create(store.doc(role + 'Profiles/' + uid), { uid });
      if (!i) continue;
      const ref = store.doc('mentorProfiles/u0/recommendationAccess/' + uid);
      lookups.push(ref);
      batch.create(ref, { matchId: 'm' + i });
      batch.create(store.doc('matches/m' + i), { menteeUid: uid, mentorUid: 'u0', mentorKey: 'key',
        decision: i === 1 ? 'selected' : 'pending', rank: 1 });
    }
    const imported = await getAuth(fixture).importUsers(accounts);
    assert.equal(imported.successCount, 72);
    batch.create(store.doc('mentorAssignments/key'), { menteeUid: 'u1', mentorUid: 'u0', matchId: 'm1',
      assignedAt: Timestamp.fromMillis(1000) });
    batch.create(store.doc('matches/m1/mentorView/details'), { reasonsEn: ['mentor only'] });
    batch.create(store.doc('matches/m1/menteeView/details'), { reasonsEn: ['mentee only'] });
    await batch.commit();
    const protectedDocs = await store.getAll(...['users/u1', 'mentorProfiles/u0', 'menteeProfiles/u1',
      'matches/m1', 'mentorAssignments/key', 'matches/m1/mentorView/details', 'matches/m1/menteeView/details']
      .map(name => store.doc(name)));
    const dir = await backup();
    const preview = JSON.parse(await retire(dir, '--dry-run'));
    assert.equal(preview.documents, 71);
    await assert.rejects(retire(dir, ...apply(preview.confirmation)), /consumers-retired/);
    await assert.rejects(retire(dir, ...apply('0'.repeat(64)), '--consumers-retired'), /reviewed preview/);
    const child = lookups[0].collection('history').doc('record');
    await child.create({ keep: true });
    await assert.rejects(retire(dir, ...apply(preview.confirmation), '--consumers-retired'), /descendants/);
    await child.delete();
    assert.equal((await store.collectionGroup('recommendationAccess').get()).size, 71);
    const result = JSON.parse(await retire(dir, ...apply(preview.confirmation), '--consumers-retired'));
    assert.equal(result.verified, true);
    assert.equal((await store.collectionGroup('recommendationAccess').get()).size, 0);
    await assertDocumentsUnchanged(protectedDocs);
    const undo = JSON.parse(await recover(dir, '--dry-run'));
    assert.notEqual(undo.confirmation, preview.confirmation);
    await assert.rejects(recover(dir, ...apply(preview.confirmation)), /reviewed preview/);
    await lookups[0].create({ matchId: 'conflict' });
    await assert.rejects(recover(dir, ...apply(undo.confirmation)), /restore collision/);
    assert.equal((await lookups[0].get()).get('matchId'), 'conflict');
    await lookups[0].delete();
    assert.equal(JSON.parse(await recover(dir, ...apply(undo.confirmation))).verified, true);
    for (const doc of await store.getAll(...lookups)) {
      assert.deepEqual(doc.data(), { matchId: 'm' + doc.id.slice(1) });
    }
    await assertDocumentsUnchanged(protectedDocs);
    await lookups[0].set({ matchId: 'm1', extra: true });
    await assert.rejects(retire(await backup(), '--dry-run'), /matchId-only/);
    await lookups[0].set({ matchId: 'missing' });
    await assert.rejects(retire(await backup(), '--dry-run'), /canonical pair/);
    await lookups[0].delete();
    await assert.rejects(retire(await backup(), '--dry-run'), /exactly 71/);
  } finally {
    await deleteApp(fixture);
    if (artifactRoot && path.basename(artifactRoot).startsWith(projectId + '-emulators-')) {
      fs.rmSync(artifactRoot, { recursive: true, force: true });
    }
  }
});

test('canonical invitation receipt backfill preserves history and rejects collisions and stale previews', async () => {
  const projectId = 'demo-receipt-' + process.pid;
  const fixture = initializeApp({ projectId }, projectId);
  const store = getFirestore(fixture);
  const env = { ...process.env, GCLOUD_PROJECT: projectId };
  const command = async (script, ...args) => (await execute(process.execPath,
    [`scripts/${script}.mjs`, '--emulator', ...args], { env })).stdout;
  const id = 'invitation0000000001';
  const original = store.doc('mentorInvitations/' + id);
  const copy = store.doc('invitations/' + id);
  const owner = store.doc('users/mentor');
  const assignment = store.doc('mentorAssignments/key');
  const assignedAt = Timestamp.fromMillis(1000);
  const invitedAt = Timestamp.fromMillis(5000);
  const recipient = 'mentor@example.test';
  const sentReceipt = { state: 'sent', mentorKey: 'key', menteeUid: 'mentee', assignedAt, invitedAt,
    recipient, sender: 'operator@example.test', messageId: 'saved' };
  const data = { ...sentReceipt, reservedUid: 'mentor' };
  const history = { kind: 'mentor', dispatchable: false, recipientUid: 'mentor',
    sourcePath: original.path, history: JSON.stringify(encode(data)) };
  let root;
  async function prepare() {
    const dir = (await command('migration-recovery', '--backup')).match(/Backup complete: (.+) \(/)[1];
    root = path.dirname(dir);
    return async (...args) => JSON.parse(await command('backfill-invitation-receipt', '--backup', dir, ...args));
  }
  try {
    await original.create(data);
    await owner.create({ role: 'mentor', mentorKey: 'key', email: recipient });
    await assignment.create({ invitationId: id, invitationState: 'sent', mentorUid: 'mentor',
      menteeUid: 'mentee', assignedAt, invitedAt });
    await copy.create({ ...history, dispatchable: true });
    await assert.rejects((await prepare())('--dry-run'), /Unverified invitation history/);
    await copy.set(history);
    const before = await store.getAll(original, owner, assignment);
    const stale = await prepare();
    const plan = await stale('--dry-run');
    await copy.update({ history: 'changed' });
    await assert.rejects(stale('--writers-paused', '--confirm', plan.confirmation), /Backup mismatch/);
    await copy.set(history);
    const run = await prepare();
    const { confirmation } = await run('--dry-run');
    await assert.rejects(run('--confirm', confirmation), /writers-paused/);
    await assert.rejects(run('--writers-paused', '--confirm', '0'.repeat(64)), /Stale preview/);
    assert.equal((await run('--writers-paused', '--confirm', confirmation)).applied, true);
    assert.deepEqual((await copy.get()).data(), { ...history, sentReceipt });
    assert.equal((await (await prepare())('--dry-run')).additions, 0);
    await assertDocumentsUnchanged(before);
  } finally {
    await deleteApp(fixture);
    if (root && path.basename(root).startsWith(projectId + '-emulators-')) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  }
});

test('mentorSharedProfiles retirement and recovery preserve consent and reject unsafe changes', async t => {
  const projectId = 'demo-projection-' + process.pid;
  const fixture = initializeApp({ projectId }, projectId);
  const store = getFirestore(fixture);
  const env = { ...process.env, GCLOUD_PROJECT: projectId };
  const command = async (script, ...args) => (await execute(process.execPath,
    [`scripts/${script}.mjs`, '--emulator', ...args], { env })).stdout;
  const source = store.doc('mentorSharedProfiles/key');
  const reverse = store.doc('menteeSharedMentorProfiles/key');
  const assignment = store.doc('mentorAssignments/key');
  const view = store.doc('matches/pair/mentorView/details');
  const disclosure = assignment.collection('disclosures').doc('mentor');
  const assignedAt = new Timestamp(1700000000, 123456000);
  const approvedAt = new Timestamp(1700000100, 654321000);
  const pair = { mentorUid: 'mentor', menteeUid: 'mentee' };
  const identity = { ...pair, assignedAt, matchId: 'pair' };
  const contact = { email: 'mentee@example.test', phone: '+15550101010' };
  const reasons = { matchReasonsEn: 'Career\nGrowth', matchReasonsHe: 'קריירה' };
  const legacy = { ...pair, ...contact, ...reasons, assignedAt, approvedAt, displayName: 'Example',
    sharedInterestsEn: 'Design', sharedInterestsHe: 'עיצוב' };
  const details = { reasonsEn: ['Career', 'Growth'], reasonsHe: ['קריירה'],
    matchedAreasEn: ['Design'], matchedAreasHe: ['עיצוב'] };
  const protectedRefs = [assignment, view, disclosure, ...['users/mentor', 'users/mentee',
    'mentorProfiles/mentor', 'menteeProfiles/mentee', 'matches/pair', 'matches/pair/menteeView/details']
    .map(name => store.doc(name))];
  let artifactRoot;
  async function prepare(overrides = {}) {
    const dir = (await command('migration-recovery', '--backup')).match(/Backup complete: (.+) \(/)[1];
    artifactRoot = path.dirname(dir);
    const manifest = fs.readFileSync(path.join(dir, 'manifest.json'));
    const review = JSON.stringify({ target: JSON.parse(manifest).project, scope: 'mentorSharedProfiles',
      backup: digest(manifest), release: 'emulator', evidence: 'synthetic consumer review',
      activeReaders: 0, activeWriters: 0, rulesChecked: true, consentPreserved: true,
      archiveRetained: true, ...overrides });
    fs.writeFileSync(path.join(dir, 'consumer-review.json'), review, { mode: 0o600, flag: 'wx' });
    const flags = ['--consumer-review', digest(review), '--consumers-retired', '--consent-reviewed'];
    return {
      dir,
      retire: (...args) => command('retire-legacy-firestore', '--scope', 'mentorSharedProfiles',
        '--backup', dir, ...flags, ...args),
      restore: (...args) => command('migration-recovery', '--restore-mentor-shared-profile', dir, ...flags, ...args)
    };
  }
  const apply = hash => ['--apply', '--writers-paused', '--confirm', hash];
  try {
    const batch = store.batch();
    for (const role of ['mentor', 'mentee']) {
      const email = role + '@example.test';
      await getAuth(fixture).createUser({ uid: role, email });
      batch.create(store.doc('users/' + role), { role, email, ...(role === 'mentor'
        ? { mentorKey: 'key' } : { selection: { mentorKey: 'key', matchId: 'pair' } }) });
      batch.create(store.doc(role + 'Profiles/' + role), { uid: role, displayName: 'Example' });
    }
    batch.create(store.doc('matches/pair'), { ...pair, mentorKey: 'key', decision: 'selected', rank: 1 });
    batch.create(assignment, { ...identity, accessState: 'approved', accessFor: identity,
      accessChangedAt: approvedAt, accessChangedBy: 'operator' });
    batch.create(view, details);
    batch.create(store.doc('matches/pair/menteeView/details'), { reasonsEn: ['Other audience'] });
    batch.create(disclosure, { ...contact, ...reasons, approvedAt, assignedAt, matchId: 'pair' });
    batch.create(source, legacy);
    await batch.commit();

    await t.test('mentorSharedProfiles rejects unsafe consumers, inventory, consent and parity', async () => {
      const unsafe = await prepare({ activeReaders: 1 });
      await assert.rejects(unsafe.retire('--dry-run'), /consumer and consent review/);
      const reviewed = await prepare();
      await assert.rejects(command('retire-legacy-firestore', '--scope', 'mentorSharedProfiles',
        '--backup', reviewed.dir, '--dry-run'), /Choose --live/);
      await reverse.create({ historical: true });
      await assert.rejects(reviewed.retire('--dry-run'), /inventory or descendants/);
      await reverse.delete();
      const child = source.collection('history').doc('event');
      await child.create({ preserve: true });
      await assert.rejects(reviewed.retire('--dry-run'), /inventory or descendants/);
      await child.delete();
      await assignment.update({ accessState: 'revoked' });
      await assert.rejects((await prepare()).retire('--dry-run'), /approval missing, revoked or stale/);
      await assignment.update({ accessState: 'approved' });
      await disclosure.update({ phone: '+15550109999' });
      await assert.rejects((await prepare()).retire('--dry-run'), /recipient-approved values disagree/);
      await disclosure.update({ phone: contact.phone });
      await view.update({ matchedAreasHe: ['שונה'] });
      await assert.rejects((await prepare()).retire('--dry-run'), /parity failed/);
      await view.set(details);
      assert.deepEqual((await source.get()).data(), legacy);
    });

    await t.test('mentorSharedProfiles rechecks versions and removes only the approved projection', async () => {
      const stale = await prepare();
      const preview = JSON.parse(await stale.retire('--dry-run'));
      await source.update({ displayName: 'Changed' });
      await assert.rejects(stale.retire(...apply(preview.confirmation)), /Projection changed/);
      assert.equal((await source.get()).get('displayName'), 'Changed');
      await source.set(legacy);
    });

    await t.test('mentorSharedProfiles restores exact consent without overwriting newer records', async () => {
      const before = await store.getAll(...protectedRefs);
      const { retire, restore } = await prepare();
      const plan = JSON.parse(await retire('--dry-run'));
      assert.deepEqual([plan.documents, plan.reverseDocuments, plan.holds], [1, 0, []]);
      await assert.rejects(retire('--apply', '--confirm', plan.confirmation), /writers-paused/);
      await assert.rejects(retire(...apply('0'.repeat(64))), /reviewed projection preview/);
      assert.deepEqual((await source.get()).data(), legacy);
      assert.equal(JSON.parse(await retire(...apply(plan.confirmation))).verified, true);
      assert.equal((await source.get()).exists, false);
      await assertDocumentsUnchanged(before);
      const undo = JSON.parse(await restore('--dry-run'));
      assert.notEqual(undo.confirmation, plan.confirmation);
      await assert.rejects(restore(...apply(plan.confirmation)), /reviewed projection preview/);
      await source.create({ preserve: true });
      await assert.rejects(restore(...apply(undo.confirmation)), /inventory or descendants/);
      assert.deepEqual((await source.get()).data(), { preserve: true });
      await source.delete();
      assert.equal(JSON.parse(await restore(...apply(undo.confirmation))).verified, true);
      assert.deepEqual((await source.get()).data(), legacy);
      assert.equal((await reverse.get()).exists, false);
      await assertDocumentsUnchanged(before);
      await assert.rejects(restore(...apply(undo.confirmation)), /inventory or descendants/);
    });
  } finally {
    await deleteApp(fixture);
    if (artifactRoot && path.basename(artifactRoot).startsWith(projectId + '-emulators-')) {
      fs.rmSync(artifactRoot, { recursive: true, force: true });
    }
  }
});

test('legacy backup rehearsal restores typed mentee and binding records only in the dedicated emulator', async () => {
  const directory = fs.mkdtempSync(path.join(root, 'legacy-restore-'));
  const stamp = new Timestamp(1_700_000_000, 123_456_000);
  const documents = [
    { path: 'mentees/rehearsal-mentee', data: encode({ firstSelectionAt: stamp, feedbackActionCount: 2n,
      notes: { values: ['fixture', null] } }) },
    { path: 'mentorBindings/rehearsal-key', data: encode({ uid: 'rehearsal-mentor' }) },
    { path: 'users/unrelated', data: encode({ role: 'admin' }) }
  ];
  const files = { 'firestore.json': JSON.stringify({ documents }), 'auth-metadata.json': '[]' };
  const checksums = Object.fromEntries(Object.entries(files).map(([name, contents]) => [name, digest(contents)]));
  const manifest = { version: 1, project: 'demo-synthetic-backup', database: '(default)',
    finishedAt: new Date().toISOString(), documents: documents.length, accounts: 0, checksums };
  for (const [name, contents] of Object.entries({ ...files, 'manifest.json': JSON.stringify(manifest) })) {
    fs.writeFileSync(path.join(directory, name), contents, { mode: 0o600 });
  }
  const projectId = 'demo-legacy-restore';
  const env = { ...process.env, GCLOUD_PROJECT: projectId };
  const restore = () => execute(process.execPath,
    ['scripts/rehearse-legacy-restore.mjs', '--emulator', '--backup', directory], { env });
  fs.writeFileSync(path.join(directory, 'firestore.json'), '{}');
  await assert.rejects(restore(), /Backup checksum mismatch/);
  fs.writeFileSync(path.join(directory, 'firestore.json'), files['firestore.json']);
  assert.deepEqual(JSON.parse((await restore()).stdout), { restored: 2, verified: 2, target: projectId });
  const isolatedApp = initializeApp({ projectId }, 'legacy-restore-verification');
  try {
    const firestore = getFirestore(isolatedApp);
    firestore.settings({ useBigInt: true });
    for (const record of documents.slice(0, 2)) {
      assert.deepEqual(encode((await firestore.doc(record.path).get()).data()), record.data);
    }
    assert.equal((await firestore.doc('users/unrelated').get()).exists, false);
    await assert.rejects(restore(), /Use a fresh emulator/);
  } finally {
    await deleteApp(isolatedApp);
  }
});

test('migration rehearsal isolates artifacts, resumes provisioning and reverses its Firestore writes', async () => {
  const projectId = 'demo-mentor-migration-rehearsal';
  const isolatedApp = initializeApp({ projectId }, projectId);
  const isolatedDb = getFirestore(isolatedApp);
  const isolatedAuth = getAuth(isolatedApp);
  let artifactRoot;
  const command = async (script, ...args) => (await execute(process.execPath, [`scripts/${script}.mjs`, '--emulator', ...args], {
    env: { ...process.env, GCLOUD_PROJECT: projectId }
  })).stdout;
  const uid = 'rehearsal-mentee';
  const menteeEmail = 'rehearsal-mentee@example.test';
  const mentorEmail = 'rehearsal-mentor@example.test';
  const key = 'rehearsal-mentor';
  const stamp = new Timestamp(1700000000, 456000);
  const initial = { menteeId: uid, mentorKey: key, decision: 'selected', rank: 1, matchScore: 87.45, generatedAt: stamp };
  try {
    await isolatedAuth.createUser({ uid, email: menteeEmail, password: 'original-password' });
    const historicalUid = 'historical-mentor';
    const historicalEmail = 'historical-mentor@example.test';
    await isolatedAuth.createUser({ uid: historicalUid, email: historicalEmail, password: 'historical-password' });
    const batch = isolatedDb.batch();
    for (const [ref, data] of Object.entries({
      [`users/${uid}`]: { role: 'mentee', email: menteeEmail },
      [`mentees/${uid}`]: { email: menteeEmail, cohort: 'מחזור ט', selectedMatchId: 'original', selectedMentorKey: key },
      [`adminMentors/${key}`]: { mentorEmail, mentorFullName: 'Rehearsal Mentor' },
      [`mentorAssignments/${key}`]: { menteeUid: uid, assignedAt: stamp },
      'matches/original': initial,
      [`users/${historicalUid}`]: { role: 'mentor', mentorKey: 'historical-key', email: historicalEmail },
      'adminMentors/historical-key': { mentorEmail: historicalEmail },
      'mentorBindings/historical-key': { uid: historicalUid },
      'mentorInvitations/historical': { state: 'sent', mentorKey: 'historical-key', recipient: historicalEmail,
        recipientUid: historicalUid, reservedUid: 'unused-reservation', messageId: 'old-message@example.test', invitedAt: stamp },
      'users/operator': { role: 'admin', canApproveInvitations: true }
    })) batch.set(isolatedDb.doc(ref), data);
    await batch.commit();
    const { input } = workbookV2('migration-rehearsal', [{ menteeEmail, cohort: 'מחזור ט' }],
      [{ mentorEmail, mentorBioEn: 'Reviewed profile text', mentorPhone: '+972501234567' }],
      [v2Recommendation(menteeEmail, mentorEmail)]);
    const backup = (await command('migration-recovery', '--backup')).match(/Backup complete: (.+) \(/)[1];
    const plan = (await command('migration-recovery', '--dry-run', '--workbook', input)).match(/Plan: (.+) \(/)[1];
    artifactRoot = path.dirname(backup);
    const hash = path.basename(plan).slice(5, -5);
    // Reproduce a crash after Auth creation and before the atomic Firestore write.
    const receipt = path.join(artifactRoot, `execution-${hash}`);
    fs.mkdirSync(receipt, { mode: 0o700, recursive: true });
    const mentorUid = '9f93e61f-7013-42f0-9c83-ab74daabb4df';
    const password = 'fixture-reserved-password';
    fs.writeFileSync(path.join(receipt, `auth-${digest(`auth:${key}`)}.json`),
      JSON.stringify({ uid: mentorUid, name: 'Rehearsal Mentor', email: mentorEmail, password }), { mode: 0o600 });
    await isolatedAuth.createUser({ uid: mentorUid, email: mentorEmail, password });

    const apply = ['--apply', '--backup', backup, '--plan', plan, '--workbook', input, '--confirm', `apply:${hash}`];
    await command('migration-execute', ...apply);
    assert.match(await command('migration-execute', ...apply), /already committed/);
    assert.equal((await isolatedDb.doc('matches/original').get()).get('mentorUid'), mentorUid);
    assert.ok((await isolatedDb.doc('matches/original').get()).get('generatedAt').isEqual(stamp));
    assert.equal((await isolatedDb.doc(`mentorAssignments/${key}`).get()).get('matchId'), 'original');
    assert.equal((await isolatedAuth.getUserByEmail(mentorEmail)).uid, mentorUid);
    assert.equal((await isolatedDb.collection('mentorInvitations').get()).size, 1);
    const copied = await isolatedDb.doc('invitations/historical').get();
    assert.equal(copied.get('recipientUid'), historicalUid);
    assert.equal(copied.get('dispatchable'), false);

    await command('migration-execute', '--rollback', '--backup', backup, '--plan', plan, '--confirm', `rollback:${hash}`);
    assert.deepEqual((await isolatedDb.doc('matches/original').get()).data(), initial);
    assert.equal((await isolatedDb.doc(`users/${mentorUid}`).get()).exists, false);
    assert.equal((await isolatedAuth.getUserByEmail(mentorEmail)).uid, mentorUid);
  } finally {
    await deleteApp(isolatedApp);
    if (artifactRoot && path.basename(artifactRoot).startsWith(projectId + '-emulators-')) {
      fs.rmSync(artifactRoot, { recursive: true, force: true });
    }
  }
});
