// Run against a local emulator only:
// firebase emulators:exec --only firestore --project demo-match-removal "node --test scripts/test-match-removal.rules.mjs"
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { deleteDoc, deleteField, doc, getDoc, runTransaction, serverTimestamp, writeBatch } from 'firebase/firestore';

let environment;
let admin;
const matchData = { menteeId: 'mentee-a', mentorKey: 'mentor-a', decision: 'pending', rank: 1 };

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
  await seed('matches/match-b', { ...matchData, menteeId: 'mentee-b' });
  await seed('adminMentors/mentor-a', { mentorFullName: 'Mentor A' });
});

for (const decision of ['pending', 'liked', 'passed']) {
  test(`admin can remove a ${decision} match without changing other records`, async () => {
    await seed('matches/match-a', { ...matchData, decision });
    const paths = ['matches/match-b', 'adminMentors/mentor-a', 'mentees/mentee-a'];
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

for (const selection of [{ selectedMatchId: 'match-a' }, { selectedMentorKey: 'mentor-a' }]) {
  test(`blocks a profile selection via ${Object.keys(selection)[0]}`, async () => {
    await seed('mentees/mentee-a', selection);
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
  await seed('mentees/mentee-a', { selectedMatchId: 'other-match', selectedMentorKey: 'other-mentor' });
  await seed('mentorAssignments/other-mentor', { menteeUid: 'mentee-a' });
  await assertSucceeds(deleteDoc(doc(admin, 'matches/match-a')));
});

test('fails closed for a missing mentee profile', async () => {
  await environment.withSecurityRulesDisabled(context => deleteDoc(doc(context.firestore(), 'mentees/mentee-a')));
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
  batch.set(doc(admin, 'mentorAssignments/mentor-a'), { menteeUid: 'mentee-a', assignedAt: serverTimestamp() });
  batch.update(doc(admin, 'mentees/mentee-a'), {
    selectedMatchId: 'match-a', selectedMentorKey: 'mentor-a', selectedMentorRank: 1, selectedAt: serverTimestamp()
  });
  batch.delete(doc(admin, 'matches/match-a'));
  await assertFails(batch.commit());
});

test('transaction deletes only its match', async () => {
  await assertSucceeds(runTransaction(admin, async transaction => {
    const ref = doc(admin, 'matches/match-a');
    await Promise.all([
      transaction.get(ref),
      transaction.get(doc(admin, 'mentees/mentee-a')),
      transaction.get(doc(admin, 'mentorAssignments/mentor-a'))
    ]);
    transaction.delete(ref);
  }));
  assert.equal((await getDoc(doc(admin, 'matches/match-b'))).exists(), true);
});

test('preserves selection and clearing flows; removal requires clearing first', async () => {
  const matchRef = doc(admin, 'matches/match-a');
  const menteeRef = doc(admin, 'mentees/mentee-a');
  const assignmentRef = doc(admin, 'mentorAssignments/mentor-a');
  const select = writeBatch(admin);
  select.set(assignmentRef, { menteeUid: 'mentee-a', assignedAt: serverTimestamp() });
  select.update(menteeRef, {
    selectedMatchId: 'match-a', selectedMentorKey: 'mentor-a', selectedMentorRank: 1, selectedAt: serverTimestamp()
  });
  select.update(matchRef, { decision: 'selected' });
  await assertSucceeds(select.commit());
  await assertFails(deleteDoc(matchRef));

  const clear = writeBatch(admin);
  clear.delete(assignmentRef);
  clear.update(menteeRef, {
    selectedMatchId: deleteField(), selectedMentorKey: deleteField(),
    selectedMentorRank: deleteField(), selectedAt: deleteField()
  });
  clear.update(matchRef, { decision: 'pending' });
  await assertSucceeds(clear.commit());
  await assertSucceeds(deleteDoc(matchRef));
});
