import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { createHmac } from 'node:crypto';
import XLSX from 'xlsx';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { runImport } from './import-matches.mjs';

assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '', /^(localhost|127\.0\.0\.1):\d+$/);
assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? '', /^(localhost|127\.0\.0\.1):\d+$/);
const app = initializeApp({ projectId: 'demo-mentor-import' });
const db = getFirestore(app);
const auth = getAuth(app);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mentor-import-'));
const secret = 'local-emulator-test-key';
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

function workbook(label, rows) {
  const input = path.join(root, `${label}.xlsx`);
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows));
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

test('add ten accounts while three existing mentees, selections and assignments remain untouched', async () => {
  const oldRows = [];
  const refs = [];
  const authBefore = [];
  const stamp = Timestamp.fromMillis(1730000000000);
  for (let i = 0; i < 3; i++) {
    const uid = `old-${i}`;
    const email = `${uid}@example.test`;
    const mentorEmail = `old-mentor-${i}@example.test`;
    const mentorKey = `m_${createHmac('sha256', secret).update(mentorEmail).digest('hex')}`;
    const matchId = `legacy-${i}`;
    authBefore.push((await auth.createUser({ uid, email, password: 'existing-password', displayName: 'Original' })).toJSON());
    const docs = {
      [`users/${uid}`]: { role: 'mentee', firstLoginAt: stamp, lastLoginAt: stamp },
      [`mentees/${uid}`]: { email, cohort: 'original', createdAt: stamp, firstSelectedAt: stamp,
        selectedAt: stamp, selectedMatchId: matchId, selectedMentorKey: mentorKey, selectedMentorRank: 1 },
      [`matches/${matchId}`]: { menteeId: uid, mentorKey, rank: 1, decision: 'selected' },
      [`mentorAssignments/${mentorKey}`]: { menteeUid: uid, assignedAt: stamp },
      [`adminMentors/${mentorKey}`]: { mentorEmail, mentorFullName: 'Original Mentor' }
    };
    for (const [document, data] of Object.entries(docs)) {
      const ref = db.doc(document);
      await ref.create(data);
      refs.push(ref);
    }
    if (i < 2) oldRows.push({ ...row(email, mentorEmail), cohort: i === 0 ? 'original' : 'conflict' });
  }
  const before = await db.getAll(...refs);
  const newRows = Array.from({ length: 10 }, (_, i) => row(`new-${i}@example.test`));
  const duplicate = { ...newRows[0], menteeEmail: ' NEW-0@EXAMPLE.TEST ', mentorEmail: ' MENTOR@EXAMPLE.TEST ' };
  const options = workbook('main', [...oldRows, ...newRows, duplicate]);
  const dryRun = await runImport({ ...options, dryRun: true });
  assert.equal(dryRun.duplicates, 1);
  assert.equal(fs.existsSync(options.output), false);
  await assert.rejects(auth.getUserByEmail(newRows[0].menteeEmail), { code: 'auth/user-not-found' });

  const summary = await runImport(options);
  assert.deepEqual(summary.errors, []);
  assert.equal(summary.conflicts.length, 1);
  assert.equal(summary.createdUsers, 10);
  assert.equal(summary.existingUsers, 2);
  assert.equal(summary.addedMatches, 10);
  assert.equal(summary.duplicates, 1);
  assert.equal(fs.statSync(summary.credentialsFile).mode & 0o777, 0o600);
  const csv = fs.readFileSync(summary.credentialsFile, 'utf8');
  assert.equal(csv.trim().split('\r\n').length, 11);
  assert.doesNotMatch(csv, /old-\d/);
  const credentials = XLSX.utils.sheet_to_json(XLSX.read(csv, { type: 'string', raw: true }).Sheets.Sheet1);
  assert.equal(credentials.length, 10);
  for (const { password } of credentials) {
    assert.ok(typeof password === 'string' && /^[A-HJ-NP-Za-km-np-z2-9!#$%&*?]{12}$/.test(password),
      'Each password must be 12 characters drawn from the unambiguous alphabet');
    assert.ok(/[A-Z]/.test(password) && /[a-z]/.test(password) && /[2-9]/.test(password) && /[!#$%&*?]/.test(password),
      'Each password must contain all four character classes');
  }
  await assertCanSignIn(credentials[0].email, credentials[0].password);
  const newUser = await auth.getUserByEmail(newRows[0].menteeEmail);
  const newMentee = await db.doc(`mentees/${newUser.uid}`).get();
  assert.equal(newMentee.get('firstName'), 'Test');
  assert.equal(newMentee.get('cohort'), 'test cohort');
  assert.equal(newMentee.get('createdAt').toMillis(), Date.parse(newUser.metadata.creationTime));

  const repeat = await runImport(options);
  assert.deepEqual(repeat.errors, []);
  assert.equal(repeat.addedMatches, 0);
  assert.equal(repeat.createdUsers, 0);
  assert.equal(repeat.credentialsFile, undefined);
  const afterDocs = await db.getAll(...refs);
  for (const [index, doc] of afterDocs.entries()) {
    assert.deepEqual(doc.data(), before[index].data(), doc.ref.path);
    assert.ok(doc.updateTime.isEqual(before[index].updateTime), doc.ref.path);
  }
  for (const user of authBefore) assert.deepEqual((await auth.getUser(user.uid)).toJSON(), user);
});

test('conflicting or malformed rows stop all provisioning before writes', async () => {
  const candidate = row('invalid-batch@example.test');
  const other = { ...row('bad-score@example.test'), matchScore: '' };
  const result = await runImport(workbook('invalid', [candidate, { ...candidate, matchScore: 10 }, other]));
  assert.equal(result.errors.length, 2);
  assert.match(result.errors[0], /^Row 3: Conflicting/);
  assert.match(result.errors[1], /^Row 4: Invalid matchScore/);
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
  assert.deepEqual(updated.data(), { ...profile.data(), cohort });
  await assertCanSignIn(email, 'original-secret');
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

test('concurrent imports sharing one output directory publish credentials only once', async () => {
  const email = 'shared-directory@example.test';
  const options = workbook('shared-directory', [row(email)]);
  let arrivals = 0;
  let release;
  const ready = new Promise(resolve => { release = resolve; });
  const wrappedDb = Object.create(db);
  wrappedDb.runTransaction = async callback => {
    // Both imports have observed the same pending credentials before export.
    if (++arrivals === 2) release();
    await ready;
    return db.runTransaction(callback);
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
