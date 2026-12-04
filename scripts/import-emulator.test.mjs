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
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { initializeApp as initializeClient, deleteApp as deleteClient } from 'firebase/app';
import { getAuth as getClientAuth, connectAuthEmulator, verifyPasswordResetCode,
  confirmPasswordReset, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore as getClientFirestore, connectFirestoreEmulator, doc, getDocFromServer,
  collection, query, where, getDocsFromServer, runTransaction, serverTimestamp } from 'firebase/firestore';
import { exportCredentials, runImport } from './import-matches.mjs';
import { runImportV2 } from './import-v2.mjs';
import { publishAssignmentProfile } from './publish-assignment-profile.mjs';
import { digest } from './firebase-script-utils.mjs';

assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '', /^(localhost|127\.0\.0\.1):\d+$/);
assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? '', /^(localhost|127\.0\.0\.1):\d+$/);
const app = initializeApp({ projectId: 'demo-mentor-import' });
const db = getFirestore(app);
const auth = getAuth(app);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mentor-import-'));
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
  assert.ok(mentor.exists);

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
  assert.equal((await getDocFromServer(doc(clientDb, 'mentees', user.uid))).get('email'), email);
  const matches = await getDocsFromServer(query(collection(clientDb, 'matches'), where('menteeId', '==', user.uid)));
  assert.equal(matches.size, 1);
  assert.equal(matches.docs[0].get('mentorKey'), mentorKey(mentorEmail));
});

function workbookV2(label, mentees, mentors, matches) {
  const book = XLSX.utils.book_new();
  for (const [name, rows, headers] of [
    ['Mentees', mentees, ['menteeEmail', 'menteeName', 'cohort', 'menteePhone', 'menteeBioEn', 'menteeBioHe',
      'menteeProfessionalBackgroundEn', 'menteeProfessionalBackgroundHe', 'menteeGoalsEn', 'menteeGoalsHe',
      'menteeInterestsEn', 'menteeInterestsHe', 'menteeHobbiesEn', 'menteeHobbiesHe', 'menteeLanguages']],
    ['Mentors', mentors, ['mentorEmail', 'mentorName', 'mentorPhone', 'mentorBioEn', 'mentorBioHe',
      'mentorProfessionalBackgroundEn', 'mentorProfessionalBackgroundHe', 'mentorInterestsEn', 'mentorInterestsHe',
      'mentorHobbiesEn', 'mentorHobbiesHe', 'mentorLanguages', 'isActive']],
    ['Matches', matches, ['menteeEmail', 'mentorEmail', 'rank', 'matchScore', 'menteeReasonsEn', 'menteeReasonsHe',
      'mentorReasonsEn', 'mentorReasonsHe', 'matchedAreasEn', 'matchedAreasHe', 'generatedAt']]
  ]) {
    const sheet = XLSX.utils.aoa_to_sheet([headers, ...rows.map(row => headers.map(key => row[key]))]);
    if (name === 'Matches') {
      for (let index = 0; index < rows.length; index++) sheet[`K${index + 2}`].z = 'yyyy-mm-dd hh:mm:ss';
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
  // Firestore stores timestamps at microsecond precision.
  const assignedAt = new Timestamp(1700000000, 456000);
  const assignmentRef = db.doc(`mentorAssignments/${key}`);
  await auth.createUser({ uid: protectedUid, email: assignedEmail, password: 'original-v2-password' });
  await Promise.all([
    db.doc(`users/${protectedUid}`).create({ email: assignedEmail, role: 'mentee' }),
    db.doc(`mentees/${protectedUid}`).create({ email: assignedEmail, cohort: 'מחזור ט', firstName: 'Original' }),
    assignmentRef.create({ menteeUid: protectedUid, assignedAt }),
    db.doc(`adminMentors/${key}`).create({ mentorEmail, mentorFullName: 'Original Mentor' }),
    db.doc('matches/v2-protected-match').create({
      menteeId: protectedUid, mentorKey: key, rank: 4, matchScore: 73.25, generatedAt: assignedAt, decision: 'pending'
    })
  ]);
  const before = (await db.doc('matches/v2-protected-match').get()).data();
  const priorAssignment = await assignmentRef.get();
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
  assert.equal(applied.createdUsers, 3);
  assert.equal(applied.newMatches, 1);
  assert.equal(applied.credentialsFiles.length, 1);
  const [csvPath] = applied.credentialsFiles;
  assert.equal(fs.statSync(csvPath).mode & 0o777, 0o600);
  assert.deepEqual(fs.readFileSync(csvPath, 'utf8').trim().split('\r\n').sort(), [
    'name,email,cohort', `"New Mentee","${newEmail}",""`, `"","${mentorEmail}",""`,
    `"","${alternateMentorEmail}",""`
  ].sort());
  const newUid = (await auth.getUserByEmail(newEmail)).uid;
  const mentorUid = (await auth.getUserByEmail(mentorEmail)).uid;
  assert.equal((await db.doc(`users/${mentorUid}`).get()).get('role'), 'mentor');
  assert.equal((await db.doc(`mentorBindings/${key}`).get()).get('uid'), mentorUid);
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
  await assertCanSignIn(assignedEmail, 'original-v2-password');
});

test('migration rehearsal isolates artifacts, resumes provisioning and reverses its Firestore writes', async () => {
  const projectId = 'demo-mentor-migration-rehearsal';
  const isolatedApp = initializeApp({ projectId }, projectId);
  const isolatedDb = getFirestore(isolatedApp);
  const isolatedAuth = getAuth(isolatedApp);
  const execute = promisify(execFile);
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

    const options = { db: isolatedDb, auth: isolatedAuth, mentorKey: key, operatorUid: 'operator', subject: 'mentor',
      fields: ['email', 'summaryEn'], consentRef: 'synthetic-approved-fixture' };
    const reviewed = await publishAssignmentProfile(options);
    await assert.rejects(publishAssignmentProfile({ ...options, confirmation: 'wrong' }), /Approval hash differs/);
    await publishAssignmentProfile({ ...options, confirmation: reviewed.hash });
    const projection = isolatedDb.doc(`menteeSharedMentorProfiles/${key}`);
    assert.equal((await projection.get()).get('summaryEn'), 'Reviewed profile text');
    assert.equal((await projection.get()).get('phone'), undefined);
    // The trusted publisher is a separate operation. Remove its fixture output before testing executor-only rollback.
    await projection.delete();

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
