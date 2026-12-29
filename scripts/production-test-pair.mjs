import { randomUUID } from 'node:crypto';
import { closeSync, lstatSync, openSync, readFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { digest, ensurePrivateDirectory, generatePassword, initializeScriptFirebase, privatePath, writeOnce } from './firebase-script-utils.mjs';

const { values } = parseArgs({ options: {
  live: { type: 'boolean' }, create: { type: 'boolean' }, cleanup: { type: 'boolean' }
} });
if (!values.live || Boolean(values.create) === Boolean(values.cleanup)) {
  throw new Error('Use --live with exactly one of --create or --cleanup.');
}
if (values.create && !process.stdout.isTTY) {
  throw new Error('Run --create directly in a local terminal so credentials are not printed into redirected output.');
}

function requireState(condition, message) {
  if (!condition) throw new Error(message);
}

async function optionalAccount(read) {
  try {
    return await read();
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
    return undefined;
  }
}

const directory = path.join(privatePath, 'production-test-pair');
const receiptPath = path.join(directory, 'receipt.json');
const lockPath = path.join(directory, 'operation.lock');
const { app, target } = initializeScriptFirebase({ live: true, requireFirestore: true });
let lock;
try {
  requireState(target === 'mentor-mentee-mvp', 'Unexpected Firebase project.');
  ensurePrivateDirectory(directory);
  lock = openSync(lockPath, 'wx', 0o600);
  const auth = getAuth(app);
  const db = getFirestore(app);
  let receipt;
  try {
    const stat = lstatSync(receiptPath);
    requireState(stat.isFile() && stat.uid === process.getuid() && (stat.mode & 0o077) === 0,
      'The fixture receipt must be a private regular file owned by the current user.');
    receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' || values.cleanup) throw error;
    const id = randomUUID();
    receipt = { target, id, createdAt: Date.now(), passwords: {
      mentee: generatePassword(), mentor: generatePassword()
    } };
    writeOnce(receiptPath, JSON.stringify(receipt) + '\n');
  }
  requireState(receipt.target === target && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(receipt.id)
    && Number.isSafeInteger(receipt.createdAt) && ['mentee', 'mentor'].every(role =>
      typeof receipt.passwords?.[role] === 'string' && receipt.passwords[role].length >= 12), 'Invalid fixture receipt.');

  function person(role) {
    const uid = `test-${role}-${receipt.id}`;
    return { uid, role, email: `${uid}@example.invalid`, name: `TEST ONLY – Fake ${role}`,
      password: receipt.passwords[role] };
  }
  const mentee = person('mentee');
  const mentor = person('mentor');
  const mentorKey = `m_${digest('fixture:' + receipt.id)}`;
  const matchId = digest(JSON.stringify([mentee.uid, mentorKey]));
  const createdAt = Timestamp.fromMillis(receipt.createdAt);
  const records = new Map([
    [`users/${mentee.uid}`, { role: 'mentee', email: mentee.email, status: 'active', createdAt }],
    [`users/${mentor.uid}`, { role: 'mentor', email: mentor.email, mentorKey }],
    [`menteeProfiles/${mentee.uid}`, { uid: mentee.uid, displayName: mentee.name }],
    [`mentorProfiles/${mentor.uid}`, { uid: mentor.uid, displayName: mentor.name }],
    [`matches/${matchId}`, { menteeUid: mentee.uid, mentorUid: mentor.uid, mentorKey, rank: 1,
      matchScore: 0, decision: 'pending', generatedAt: createdAt, mentorDisplayName: mentor.name,
      mentorBio: {}, mentorProfessionalBackground: {}, mentorInterests: {} }]
  ]);
  // Older fixtures may still own this exact child. Validate it but never provision it.
  const lookup = db.doc(`mentorProfiles/${mentor.uid}/recommendationAccess/${mentee.uid}`);
  const refs = [...records.keys()].map(name => db.doc(name)).concat(lookup);
  const allowedPaths = new Set(refs.map(ref => ref.path));

  async function checkAccounts() {
    return Promise.all([mentee, mentor].map(async entry => {
      const [byUid, byEmail] = await Promise.all([
        optionalAccount(() => auth.getUser(entry.uid)),
        optionalAccount(() => auth.getUserByEmail(entry.email))
      ]);
      requireState((!byUid && !byEmail) || (byEmail?.uid === entry.uid && byUid?.email === entry.email
        && byUid.displayName === entry.name && (!byUid.disabled || values.cleanup)
        && !Object.keys(byUid.customClaims ?? {}).length
        && byUid.providerData.length === 1 && byUid.providerData[0].providerId === 'password'),
      'A fixture Auth identity changed or conflicts with another account.');
      return byUid;
    }));
  }

  async function checkFirestore(tx) {
    const snapshots = await tx.getAll(...refs);
    for (const snapshot of snapshots) {
      if (!snapshot.exists) continue;
      const data = snapshot.data();
      // Sign-in timestamps are expected after exercising the portal.
      if (snapshot.ref.parent.id === 'users') {
        for (const field of ['firstLoginAt', 'lastLoginAt']) {
          if (data[field] instanceof Timestamp) delete data[field];
        }
      }
      const expected = snapshot.ref.path === lookup.path ? { matchId } : records.get(snapshot.ref.path);
      // Older receipts created both empty maps. Never accept populated or unrelated fields.
      const historicalMatch = snapshot.ref.path === `matches/${matchId}`
        && isDeepStrictEqual(data, { ...expected, reasons: {}, matchedAreas: {} });
      requireState(historicalMatch || isDeepStrictEqual(data, expected),
        'Fixture Firestore data changed. Review it before proceeding.');
    }
    const related = [
      ['matches', 'menteeUid', mentee.uid],
      ['matches', 'mentorUid', mentor.uid], ['matches', 'mentorKey', mentorKey],
      ['mentorAssignments', 'menteeUid', mentee.uid], ['mentorAssignments', 'mentorUid', mentor.uid],
      ['users', 'selection.mentorKey', mentorKey], ['users', 'selection.matchId', matchId],
      ['users', 'mentorKey', mentorKey],
      ...[mentee, mentor].map(entry => ['users', 'email', entry.email]),
      ...['invitations', 'mentorInvitations'].flatMap(collection => [
        [collection, 'mentorKey', mentorKey], [collection, 'menteeUid', mentee.uid], [collection, 'recipientUid', mentor.uid]
      ])
    ];
    for (const [collection, key, value] of related) {
      const result = await tx.get(db.collection(collection).where(key, '==', value));
      requireState(result.docs.every(doc => allowedPaths.has(doc.ref.path)), 'External records reference the fixture.');
    }
    const otherRefs = ['mentorAssignments',
      'mentorSharedProfiles', 'menteeSharedMentorProfiles'].map(collection => db.doc(`${collection}/${mentorKey}`));
    otherRefs.push(...[mentee, mentor].flatMap(entry => [
      db.doc(`privateIntake/${entry.uid}`), db.doc(`passwordResetSessions/${entry.uid}`)
    ]));
    requireState((await tx.getAll(...otherRefs)).every(doc => !doc.exists), 'The fixture has assignment, intake, or reset data.');
    return snapshots;
  }

  const accounts = await checkAccounts();
  for (const ref of refs) {
    for (const child of await ref.listCollections()) {
      const children = await child.listDocuments();
      requireState(children.every(doc => allowedPaths.has(doc.path)), 'The fixture has unexpected subcollections.');
    }
  }
  if (values.create) {
    await db.runTransaction(checkFirestore, { readOnly: true });
    for (const [index, entry] of [mentee, mentor].entries()) {
      if (!accounts[index]) await auth.createUser({
        uid: entry.uid, email: entry.email, displayName: entry.name, password: entry.password
      });
    }
    await checkAccounts();
    await db.runTransaction(async tx => {
      for (const snapshot of await checkFirestore(tx)) {
        if (!snapshot.exists && records.has(snapshot.ref.path)) tx.create(snapshot.ref, records.get(snapshot.ref.path));
      }
    });
    for (const entry of [mentee, mentor]) console.log(`${entry.name}\nEmail: ${entry.email}\nPassword: ${entry.password}`);
  } else {
    // Close fixture sign-ins before removing records. Unrelated accounts and
    // assignments are outside the receipt and are never modified.
    await db.runTransaction(checkFirestore, { readOnly: true });
    for (const account of accounts) {
      if (!account) continue;
      await auth.updateUser(account.uid, { disabled: true });
      await auth.revokeRefreshTokens(account.uid);
    }
    await db.runTransaction(async tx => {
      for (const snapshot of await checkFirestore(tx)) if (snapshot.exists) tx.delete(snapshot.ref);
    });
    for (const account of await checkAccounts()) if (account) await auth.deleteUser(account.uid);
    console.log('Removed the test pair. The private receipt is retained for safe retries.');
  }
} finally {
  try {
    if (lock !== undefined) {
      closeSync(lock);
      unlinkSync(lockPath);
    }
  } finally {
    await deleteApp(app);
  }
}
