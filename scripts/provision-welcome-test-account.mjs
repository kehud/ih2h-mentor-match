import { parseArgs } from 'node:util';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { findUser, generatePassword, initializeScriptFirebase } from './firebase-script-utils.mjs';
import { mailbox } from './email/message.mjs';
import { assertLiveTestDocuments, assertLiveTestIsolation, assertLiveTestUser, liveTestUid } from './email/password-setup-link.mjs';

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

async function provision(auth, db, email, live) {
  await assertLiveTestIsolation(db, email);
  let [account, byEmail] = await Promise.all([findByUid(auth), findUser(auth, email)]);
  if (byEmail && byEmail.uid !== liveTestUid) throw new Error('The email belongs to a different UID.');
  if (account) assertMatches(account, email);
  let authStatus = account ? 'unchanged' : 'would-create';

  if (!account && live) {
    try {
      account = await auth.createUser({ uid: liveTestUid, email, password: generatePassword() });
      authStatus = 'created';
    } catch (error) {
      // Another invocation may have created the account, or the response may have been lost.
      account = await findByUid(auth);
      if (!account) throw error;
      authStatus = 'unchanged';
    }
    assertMatches(account, email);
  }

  const roleRef = db.doc(`users/${liveTestUid}`);
  const profileRef = db.doc(`menteeProfiles/${liveTestUid}`);
  const documents = await db.runTransaction(async tx => {
    const [role, profile] = await tx.getAll(roleRef, profileRef);
    assertLiveTestDocuments(role, profile, email);
    if (live && !role.exists) tx.create(roleRef, {
      email, role: 'mentee', status: 'active',
      createdAt: Timestamp.fromDate(new Date(account.metadata.creationTime))
    });
    if (live && !profile.exists) {
      const [firstName = '', ...lastNames] = (account.displayName ?? '').trim().split(/\s+/);
      tx.create(profileRef, {
        uid: liveTestUid, firstName, lastName: lastNames.join(' ')
      });
    }
    const missingStatus = live ? 'created' : 'would-create';
    return { user: role.exists ? 'unchanged' : missingStatus, mentee: profile.exists ? 'unchanged' : missingStatus };
  }, { readOnly: !live });
  return { auth: authStatus, documents };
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
  const { app, target } = initializeScriptFirebase({ live: true });
  try {
    const result = await provision(getAuth(app), getFirestore(app), email, live);
    console.log(JSON.stringify({ mode: live ? 'live' : 'dry-run', project: target, uid: liveTestUid, email, ...result }));
  } finally {
    await deleteApp(app);
  }
}

main().catch(() => {
  console.error('Provisioning could not be confirmed. Check Firebase credentials, UID and email conflicts, and account isolation.');
  process.exitCode = 1;
});
