import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import XLSX from 'xlsx';
import { rotatePassword } from './password-reset-session.mjs';
import { runPasswordReset } from './reset-passwords.mjs';

assert.match(process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '', /^(localhost|127\.0\.0\.1):\d+$/);
const app = initializeApp({ projectId: 'demo-mentor-reset' });
const auth = getAuth(app);
assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? '', /^(localhost|127\.0\.0\.1):\d+$/);
const db = getFirestore(app);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mentor-password-reset-'));
const originalPassword = 'Emulator-example-12!';
after(async () => {
  await deleteApp(app);
  fs.rmSync(root, { recursive: true, force: true });
});

function input(label, content) {
  const filename = path.join(root, `${label}.csv`);
  fs.writeFileSync(filename, content, { mode: 0o600 });
  return { input: filename, auth, db, output: path.join(root, label) };
}

function account(email) {
  return auth.createUser({ email, password: originalPassword });
}

async function canSignIn(email, password) {
  const endpoint = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo`;
  const result = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, returnSecureToken: true })
  });
  await result.body?.cancel();
  return result.ok;
}

async function redeemPasswordLink(email, password) {
  const link = new URL(await auth.generatePasswordResetLink(email));
  const endpoint = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:resetPassword?key=demo`;
  const payload = { oobCode: link.searchParams.get('oobCode'), newPassword: password };
  const redeem = () => fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const first = await redeem();
  await first.body?.cancel();
  assert.ok(first.ok, 'Firebase must accept the account action code');
  const repeat = await redeem();
  await repeat.body?.cancel();
  assert.equal(repeat.ok, false, 'Firebase must reject reuse of the action code');
}

function readOutput(result) {
  const csv = fs.readFileSync(result.credentialsFile, 'utf8');
  return XLSX.utils.sheet_to_json(XLSX.read(csv, { type: 'string', raw: true }).Sheets.Sheet1);
}

test('invalid or malformed input never reaches Auth', async () => {
  const shouldNotRead = { getUserByEmail: () => assert.fail('Invalid input must stop before Auth') };
  const malformed = input('malformed', 'email,name\n"one@example.test"oops,"Unused"\n');
  const missing = input('invalid', 'email,name\nvalid@example.test,Valid\n,Missing\n');
  const repeated = input('repeated-header', 'email, EMAIL\nvalid@example.test,other@example.test\n');
  for (const options of [malformed, missing, repeated]) {
    const result = await runPasswordReset({ ...options, auth: shouldNotRead });
    assert.equal(result.errors.length, 1);
    assert.equal(result.resetUsers, 0);
    assert.equal(fs.existsSync(options.output), false);
  }
});

test('missing Auth account aborts the whole batch before writing', async () => {
  const existing = 'preflight-existing@example.test';
  await account(existing);
  const options = input('preflight', `email\n${existing}\nunknown@example.test\n`);
  const result = await runPasswordReset(options);
  assert.equal(result.verifiedUsers, 1);
  assert.equal(result.errors[0].code, 'auth/user-not-found');
  assert.equal(result.resetUsers, 0);
  assert.equal(fs.existsSync(options.output), false);
  assert.ok(await canSignIn(existing, originalPassword), 'Preflight must preserve the original password');
});

test('dry runs are read-only and the reset targets each normalized email once', async () => {
  const target = 'target@example.test';
  const outsider = 'unlisted@example.test';
  await Promise.all([account(target), account(outsider)]);
  const options = input('quoted', '\uFEFFname,email,password,cohort\r\n' +
    '"Example, ""User"""," TARGET@EXAMPLE.TEST ","unused, old password","Pilot"\r\n' +
    '"Duplicate","target@example.test","ignored","Other"\r\n');
  const offline = await runPasswordReset({ ...options, auth: undefined, dryRun: true });
  assert.equal(offline.offline, true);
  assert.equal(offline.duplicates, 1);
  const dryRun = await runPasswordReset({ ...options, dryRun: true });
  assert.equal(dryRun.verifiedUsers, 1);
  assert.equal(dryRun.resetUsers, 0);
  assert.equal(fs.existsSync(options.output), false);
  assert.ok(await canSignIn(target, originalPassword), 'Dry run must preserve the original password');

  const reservedUser = await auth.getUserByEmail(target);
  const firstLoginAt = Timestamp.fromMillis(1_700_000_000_000);
  const record = db.doc(`users/${reservedUser.uid}`);
  await record.set({ role: 'mentee', firstLoginAt });
  const profile = db.doc(`mentees/${reservedUser.uid}`);
  await profile.set({ selectedMatchId: 'existing-match' });
  const assignment = db.doc('mentorAssignments/existing-mentor');
  await assignment.set({ menteeUid: reservedUser.uid });
  const result = await runPasswordReset(options);
  assert.deepEqual(result.errors, []);
  assert.ok((await record.get()).get('firstLoginAt').isEqual(firstLoginAt));
  assert.equal((await profile.get()).get('selectedMatchId'), 'existing-match');
  assert.equal((await assignment.get()).get('menteeUid'), reservedUser.uid);
  assert.equal(result.resetUsers, 1);
  assert.equal(result.duplicates, 1);
  assert.equal(fs.statSync(result.credentialsFile).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(result.credentialsFile)).mode & 0o777, 0o700);
  const output = readOutput(result);
  assert.equal(output.length, 1);
  const [{ name, email, cohort, reset_id }] = output;
  assert.equal(name, 'Example, "User"');
  assert.equal(email, target);
  assert.equal(cohort, 'Pilot');
  assert.match(reset_id, /^[a-f0-9-]{36}$/);
  assert.equal(Object.hasOwn(output[0], 'password'), false);
  const targetUser = await auth.getUserByEmail(target);
  const state = (await db.doc(`passwordResetSessions/${targetUser.uid}`).get()).data();
  assert.equal(state.resetId, reset_id);
  assert.equal(state.authAfter, Date.parse(targetUser.tokensValidAfterTime) / 1000);
  const password = 'Chosen-password8';
  await redeemPasswordLink(target, password);
  assert.ok(await canSignIn(target, password), 'The chosen password must work');
  assert.ok(!await canSignIn(target, originalPassword), 'The previous target password must no longer work');
  assert.ok(await canSignIn(outsider, originalPassword), 'The unlisted account must remain unchanged');

  const repeat = await runPasswordReset(options);
  assert.equal(repeat.resetUsers, 0);
  assert.equal(repeat.alreadyReset, 1);
  assert.equal(repeat.credentialsFile, result.credentialsFile);
  assert.ok(await canSignIn(target, password), 'Rerunning the same batch must preserve the new password');
});

test('partial recovery retries the same password after a lost response and skips confirmed users', async () => {
  const first = 'confirmed@example.test';
  const second = 'lost-response@example.test';
  const [, missingResponse] = await Promise.all([account(first), account(second)]);
  const options = input('partial', `email\n${first}\n${second}\n`);
  let passwordBeforeInterruption;
  const faulty = {
    getUser: uid => auth.getUser(uid),
    revokeRefreshTokens: uid => auth.revokeRefreshTokens(uid),
    getUserByEmail: email => auth.getUserByEmail(email),
    async updateUser(uid, fields) {
      await auth.updateUser(uid, fields);
      if (uid === missingResponse.uid) {
        passwordBeforeInterruption = fields.password;
        throw Object.assign(new Error('simulated lost response'), { code: 'auth/internal-error' });
      }
    }
  };
  const partial = await runPasswordReset({ ...options, auth: faulty });
  assert.equal(partial.resetUsers, 1);
  assert.equal(partial.errors.length, 1);
  assert.equal(partial.credentialsFile, undefined);
  assert.equal((await db.doc(`passwordResetSessions/${missingResponse.uid}`).get()).get('authAfter'), null);

  const resumed = await runPasswordReset({
    ...options,
    auth: {
      getUser: uid => auth.getUser(uid),
      revokeRefreshTokens: uid => auth.revokeRefreshTokens(uid),
      getUserByEmail: email => auth.getUserByEmail(email),
      updateUser(uid, fields) {
        assert.equal(uid, missingResponse.uid);
        assert.ok(fields.password === passwordBeforeInterruption, 'Recovery must replay the earlier password');
        return auth.updateUser(uid, fields);
      }
    }
  });
  assert.deepEqual(resumed.errors, []);
  assert.equal(resumed.resetUsers, 1);
  assert.equal(resumed.alreadyReset, 1);
  assert.equal(fs.existsSync(path.join(path.dirname(resumed.credentialsFile), 'pending.json')), false);
  for (const row of readOutput(resumed)) {
    assert.equal(Object.hasOwn(row, 'password'), false);
    assert.match(row.reset_id, /^[a-f0-9-]{36}$/);
  }
});

test('refuses to resume against a replacement Auth UID', async () => {
  const email = 'replaced@example.test';
  const original = await account(email);
  const options = input('replaced', `email\n${email}\n`);
  const interrupted = await runPasswordReset({
    ...options,
    auth: {
      getUserByEmail: address => auth.getUserByEmail(address),
      updateUser: async () => { throw Object.assign(new Error('simulated failure'), { code: 'auth/internal-error' }); }
    }
  });
  assert.equal(interrupted.errors.length, 1);
  await auth.deleteUser(original.uid);
  const replacement = await account(email);
  assert.notEqual(replacement.uid, original.uid);
  const resumed = await runPasswordReset(options);
  assert.equal(resumed.errors[0].code, 'auth/uid-changed');
  assert.equal(resumed.resetUsers, 0);
  assert.ok(await canSignIn(email, originalPassword), 'The replacement account must stay unchanged');
});

test('a failed CSV export resumes without repeating confirmed Auth updates', async t => {
  const email = 'failed-export@example.test';
  await account(email);
  const options = input('failed-export', `email\n${email}\n`);
  const linkSync = fs.linkSync;
  const fault = t.mock.method(fs, 'linkSync', (source, dest) => {
    if (path.basename(dest) === 'credentials.csv') {
      throw Object.assign(new Error('simulated export error'), { code: 'EIO' });
    }
    return linkSync(source, dest);
  });

  const incomplete = await runPasswordReset(options);
  assert.equal(incomplete.resetUsers, 1);
  assert.equal(incomplete.errors[0].code, 'EIO');
  assert.equal(incomplete.credentialsFile, undefined);
  fault.mock.restore();

  const resumed = await runPasswordReset({
    ...options,
    auth: {
      getUserByEmail: address => auth.getUserByEmail(address),
      updateUser: () => assert.fail('Export recovery must skip confirmed Auth updates')
    }
  });
  assert.deepEqual(resumed.errors, []);
  assert.equal(resumed.resetUsers, 0);
  assert.equal(resumed.alreadyReset, 1);
  assert.match(readOutput(resumed)[0].reset_id, /^[a-f0-9-]{36}$/);
});

test('a completed reset cannot be replayed after a newer reset', async () => {
  const email = 'replay-reset@example.test';
  const user = await account(email);
  const options = input('reset-generation-one', `email\n${email}\n`);
  const nextOptions = input('reset-generation-two', `email,name\n${email},Example\n`);
  const previous = await runPasswordReset(options);
  const current = await runPasswordReset(nextOptions);
  assert.deepEqual(previous.errors, []);
  assert.deepEqual(current.errors, []);

  const resetId = readOutput(previous)[0].reset_id;
  assert.equal(await rotatePassword({
    uid: user.uid, db, resetId, password: 'Replay-must-not-run8',
    auth: { updateUser: () => assert.fail('Completed resets must never rotate again') }
  }), false);
  assert.equal((await db.doc(`passwordResetSessions/${user.uid}`).get()).get('resetId'),
    readOutput(current)[0].reset_id);
});
