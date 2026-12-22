// Run against a local emulator only:
// firebase emulators:exec --only firestore --project demo-match-removal "node --test scripts/test-match-removal.rules.mjs"
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { deleteDoc, deleteField, doc, getDoc, runTransaction, serverTimestamp, writeBatch } from 'firebase/firestore';

let environment;
let admin;
const matchData = { menteeUid: 'mentee-a', mentorKey: 'mentor-a', decision: 'pending', rank: 1 };

before(async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'A local Firestore emulator is required.');
  environment = await initializeTestEnvironment({
    projectId: 'demo-match-removal',
    firestore: { rules: await readFile(new URL('../firestore.rules', import.meta.url), 'utf8') }
  });
  admin = environment.authenticatedContext('admin').firestore();
});
after(async () => { await environment?.cleanup(); });

async function seed(path, data) {
  await environment.withSecurityRulesDisabled(async context => {
    const batch = writeBatch(context.firestore());
    batch.set(doc(context.firestore(), path), data);
    await batch.commit();
  });
}

beforeEach(async () => {
  await environment.clearFirestore();
  await seed('users/admin', { role: 'admin' });
  await seed('users/mentee-a', { role: 'mentee' });
  await seed('mentees/mentee-a', { email: 'a@example.test' });
  await seed('matches/match-a', matchData);
  await seed('matches/match-b', { ...matchData, menteeUid: 'mentee-b' });
  await seed('users/mentor-uid', { role: 'mentor', mentorKey: 'mentor-a', email: 'mentor-a@example.test' });
});

for (const decision of ['pending', 'liked', 'passed']) {
  test(`admin can remove a ${decision} match without changing other records`, async () => {
    await seed('matches/match-a', { ...matchData, decision });
    const paths = ['matches/match-b', 'users/mentor-uid', 'users/mentee-a'];
    const before = await Promise.all(paths.map(path => getDoc(doc(admin, path)).then(snapshot => snapshot.data())));
    await assertSucceeds(deleteDoc(doc(admin, 'matches/match-a')));
    assert.equal((await getDoc(doc(admin, 'matches/match-a'))).exists(), false);
    const after = await Promise.all(paths.map(path => getDoc(doc(admin, path)).then(snapshot => snapshot.data())));
    assert.deepEqual(after, before);
  });
}

for (const uid of ['mentee-a', 'mentee-b', 'unknown', null]) {
  test(`denies deletion by ${uid ?? 'unauthenticated user'}`, async () => {
    const db = uid ? environment.authenticatedContext(uid).firestore() : environment.unauthenticatedContext().firestore();
    await assertFails(deleteDoc(doc(db, 'matches/match-a')));
  });
}

test('blocks the selected decision even without an assignment record', async () => {
  await seed('matches/match-a', { ...matchData, decision: 'selected' });
  await assertFails(deleteDoc(doc(admin, 'matches/match-a')));
});

for (const selection of [{ matchId: 'match-a', mentorKey: 'other-mentor' }, { matchId: 'other-match', mentorKey: 'mentor-a' }]) {
  test(`blocks deletion when either canonical lock pointer overlaps ${JSON.stringify(selection)}`, async () => {
    await seed('users/mentee-a', { role: 'mentee', selection });
    await assertFails(deleteDoc(doc(admin, 'matches/match-a')));
  });
}

for (const menteeUid of ['mentee-a', 'mentee-b']) {
  test(`blocks a mentor assigned to ${menteeUid}`, async () => {
    await seed('mentorAssignments/mentor-a', { menteeUid });
    await assertFails(deleteDoc(doc(admin, 'matches/match-a')));
  });
}

test('allows removal of another candidate when a different mentor is selected', async () => {
  await seed('users/mentee-a', { role: 'mentee', selection: { matchId: 'other-match', mentorKey: 'other-mentor' } });
  await seed('mentorAssignments/other-mentor', { menteeUid: 'mentee-a' });
  await assertSucceeds(deleteDoc(doc(admin, 'matches/match-a')));
});

test('fails closed for a missing mentee account', async () => {
  await environment.withSecurityRulesDisabled(context => deleteDoc(doc(context.firestore(), 'users/mentee-a')));
  await assertFails(deleteDoc(doc(admin, 'matches/match-a')));
});

test('an assignment saved after the panel loaded still blocks deletion', async () => {
  const staleMatch = await getDoc(doc(admin, 'matches/match-a'));
  assert.equal(staleMatch.data().decision, 'pending');
  await seed('mentorAssignments/mentor-a', { menteeUid: 'mentee-b' });
  await assertFails(deleteDoc(staleMatch.ref));
});

test('cannot delete a match while selecting it in the same batch', async () => {
  const batch = writeBatch(admin);
  batch.set(doc(admin, 'mentorAssignments/mentor-a'), { menteeUid: 'mentee-a', assignedAt: serverTimestamp(), matchId: 'match-a' });
  batch.update(doc(admin, 'users/mentee-a'), { selection: { matchId: 'match-a', mentorKey: 'mentor-a' }, firstSelectionAt: serverTimestamp() });
  batch.delete(doc(admin, 'matches/match-a'));
  await assertFails(batch.commit());
});

test('transaction deletes only its match', async () => {
  await assertSucceeds(runTransaction(admin, async transaction => {
    const ref = doc(admin, 'matches/match-a');
    await Promise.all([
      transaction.get(ref),
      transaction.get(doc(admin, 'users/mentee-a')),
      transaction.get(doc(admin, 'mentorAssignments/mentor-a'))
    ]);
    transaction.delete(ref);
  }));
  assert.equal((await getDoc(doc(admin, 'matches/match-b'))).exists(), true);
});

test('preserves selection and clearing flows; removal requires clearing first', async () => {
  const matchRef = doc(admin, 'matches/match-a');
  const assignmentRef = doc(admin, 'mentorAssignments/mentor-a');
  const userRef = doc(admin, 'users/mentee-a');
  const select = writeBatch(admin);
  select.set(assignmentRef, { menteeUid: 'mentee-a', assignedAt: serverTimestamp(), matchId: 'match-a' });
  select.update(matchRef, { decision: 'selected' });
  select.update(userRef, { selection: { matchId: matchRef.id, mentorKey: 'mentor-a' }, firstSelectionAt: serverTimestamp() });
  await assertSucceeds(select.commit());
  await assertFails(deleteDoc(matchRef));

  const clear = writeBatch(admin);
  clear.delete(assignmentRef);
  clear.update(matchRef, { decision: 'pending' });
  clear.update(userRef, { selection: deleteField() });
  await assertSucceeds(clear.commit());
  assert.equal((await getDoc(userRef)).get('selection'), undefined);
  await assertSucceeds(deleteDoc(matchRef));
});


test('canonical selection blocks removal even if the legacy pointers and assignment are missing', async () => {
  await seed('users/mentee-a', { role: 'mentee', selection: { matchId: 'match-a', mentorKey: 'mentor-a' } });
  await assertFails(deleteDoc(doc(admin, 'matches/match-a')));
});
