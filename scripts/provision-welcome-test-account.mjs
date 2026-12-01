import { parseArgs } from 'node:util';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { findUser, generatePassword, initializeScriptFirebase } from './firebase-script-utils.mjs';
import { mailbox } from './email/message.mjs';
import { assertLiveTestIsolation, assertLiveTestUser, liveTestUid } from './email/password-setup-link.mjs';

function assertMatches(user, email) {
  assertLiveTestUser(user);
  if (mailbox(user.email) !== email) throw new Error('The reserved UID belongs to a different email.');
}

async function findByUid(auth) {
  try {
    return await auth.getUser(liveTestUid);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
  }
}

async function provision(auth, db, email) {
  await assertLiveTestIsolation(db);
  const [byUid, byEmail] = await Promise.all([findByUid(auth), findUser(auth, email)]);
  if (byEmail && byEmail.uid !== liveTestUid) throw new Error('The email belongs to a different UID.');
  if (byUid) {
    assertMatches(byUid, email);
    return 'already-provisioned';
  }

  try {
    await auth.createUser({ uid: liveTestUid, email, password: generatePassword() });
    return 'created';
  } catch (error) {
    // A competing invocation may have won the create, or its response may have been lost.
    const current = await findByUid(auth);
    if (!current) throw error;
    assertMatches(current, email);
    await assertLiveTestIsolation(db);
    return 'already-provisioned';
  }
}

async function main() {
  let email;
  let live;
  try {
    const { values } = parseArgs({ options: {
      email: { type: 'string' }, 'dry-run': { type: 'boolean' }, live: { type: 'boolean' }
    } });
    if (!values.email || values.live === values['dry-run']) throw new Error();
    email = mailbox(values.email);
    live = values.live;
  } catch {
    console.error('Usage: node scripts/provision-welcome-test-account.mjs --email <test-email> (--dry-run | --live)');
    process.exitCode = 1;
    return;
  }
  if (!live) {
    console.log(JSON.stringify({ status: 'offline-dry-run', uid: liveTestUid, email }));
    return;
  }

  const { app, target } = initializeScriptFirebase({ live: true });
  try {
    const status = await provision(getAuth(app), getFirestore(app), email);
    console.log(JSON.stringify({ status, project: target, uid: liveTestUid, email }));
  } finally {
    await deleteApp(app);
  }
}

main().catch(() => {
  console.error('Provisioning could not be confirmed. Check Firebase credentials, UID and email conflicts, and account isolation.');
  process.exitCode = 1;
});
