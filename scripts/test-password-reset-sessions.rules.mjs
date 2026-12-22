import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, getDoc, serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore';

let env;
const projectId = 'demo-password-reset-rules';
const mentee = 'password-reset-mentee';
const admin = 'password-reset-admin';
const cutoff = 1_700_000_000;
const resetDoc = uid => `passwordResetSessions/${uid}`;

function client(uid, authTime, provider = 'password', issuedAt = cutoff + 100) {
  return env.authenticatedContext(uid, {
    auth_time: authTime, iat: issuedAt,
    firebase: { sign_in_provider: provider, identities: {} }
  }).firestore();
}

async function updateReset(uid, authAfter) {
  await env.withSecurityRulesDisabled(context =>
    setDoc(doc(context.firestore(), resetDoc(uid)), { resetId: 'reset', authAfter })
  );
}

before(async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? '', /^(localhost|127\.0\.0\.1):\d+$/);
  env = await initializeTestEnvironment({
    projectId, firestore: { rules: await readFile(new URL('../firestore.rules', import.meta.url), 'utf8') }
  });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    const batch = writeBatch(db);
    batch.set(doc(db, 'users', mentee), { role: 'mentee' });
    batch.set(doc(db, 'users', admin), { role: 'admin' });
    batch.set(doc(db, 'menteeProfiles', mentee), { uid: mentee, cohort: 'Demo' });
    batch.set(doc(db, 'matches', 'demo-match'), { menteeUid: mentee, decision: 'pending' });
    batch.set(doc(db, 'mentorAssignments', 'demo-mentor'), { menteeUid: mentee });
    batch.set(doc(db, 'users', 'demo-mentor'), { role: 'mentor', mentorKey: 'demo-mentor', email: 'mentor@example.test' });
    await batch.commit();
  });
});
after(async () => { await env?.cleanup(); });

test('pre-reset or refreshed tokens lose access to roles, matches, assignments, profiles, and writes', async () => {
  const old = client(mentee, cutoff - 1);
  const sameSecond = client(mentee, cutoff);
  const fresh = client(mentee, cutoff + 1);
  const wrongProvider = client(mentee, cutoff + 1, 'custom');
  const paths = [`users/${mentee}`, `menteeProfiles/${mentee}`, 'matches/demo-match', 'mentorAssignments/demo-mentor'];
  await assertSucceeds(getDoc(doc(old, paths[0])));
  await updateReset(mentee, null);
  await assertFails(getDoc(doc(fresh, paths[0])));
  await updateReset(mentee, cutoff);
  for (const path of paths) {
    await assertFails(getDoc(doc(old, path)));
    await assertFails(getDoc(doc(sameSecond, path)));
    await assertFails(getDoc(doc(wrongProvider, path)));
    await assertSucceeds(getDoc(doc(fresh, path)));
  }
  await assertFails(updateDoc(doc(old, paths[0]), { lastLoginAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(doc(fresh, paths[0]), { lastLoginAt: serverTimestamp() }));
  await assertFails(setDoc(doc(fresh, resetDoc(mentee)), { authAfter: 0 }));
  await assertFails(getDoc(doc(fresh, resetDoc(mentee))));
});

test('the admin role cannot bypass a pending reset or rewrite trusted reset state', async () => {
  const old = client(admin, cutoff - 1);
  const fresh = client(admin, cutoff + 1);
  const path = 'users/demo-mentor';
  await assertSucceeds(getDoc(doc(old, path)));
  await assertFails(setDoc(doc(old, resetDoc(mentee)), { authAfter: 0 }));
  await updateReset(admin, null);
  await assertFails(getDoc(doc(fresh, path)));
  await updateReset(admin, cutoff);
  await assertFails(getDoc(doc(old, path)));
  await assertSucceeds(getDoc(doc(fresh, path)));
});
