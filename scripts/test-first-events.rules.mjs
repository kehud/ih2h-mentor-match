import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { Timestamp, deleteField, doc, getDoc, serverTimestamp, updateDoc, writeBatch } from 'firebase/firestore';

let environment, admin, mentee, otherUser;
const historical = Timestamp.fromMillis(1_700_000_000_000);

before(async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'A local Firestore emulator is required.');
  environment = await initializeTestEnvironment({
    projectId: 'demo-first-events',
    firestore: { rules: await readFile(new URL('../firestore.rules', import.meta.url), 'utf8') }
  });
  admin = environment.authenticatedContext('admin').firestore();
  mentee = environment.authenticatedContext('mentee').firestore();
  otherUser = environment.authenticatedContext('other').firestore();
});

beforeEach(async () => {
  await environment.clearFirestore();
  await environment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    const batch = writeBatch(db);
    batch.set(doc(db, 'users/admin'), { role: 'admin' });
    batch.set(doc(db, 'users/mentee'), { role: 'mentee', lastLoginAt: historical });
    batch.set(doc(db, 'mentees/mentee'), { cohort: 'Pilot', createdAt: historical });
    batch.set(doc(db, 'matches/match'), { menteeId: 'mentee', mentorKey: 'mentor', rank: 1, decision: 'pending' });
    await batch.commit();
  });
});

after(async () => { await environment?.cleanup(); });

test('first observed login is set together with last login and stays immutable', async () => {
  const ref = doc(mentee, 'users/mentee');
  await assertFails(updateDoc(ref, { firstLoginAt: serverTimestamp() }));
  await assertFails(updateDoc(ref, { firstLoginAt: historical, lastLoginAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(otherUser, ref.path), { firstLoginAt: serverTimestamp(), lastLoginAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(ref, { firstLoginAt: serverTimestamp(), lastLoginAt: serverTimestamp() }));
  const first = (await getDoc(ref)).data();
  assert.ok(first.firstLoginAt.isEqual(first.lastLoginAt));
  assert.ok(first.firstLoginAt.toMillis() > historical.toMillis());

  await assertFails(updateDoc(ref, { lastLoginAt: serverTimestamp(), firstLoginAt: deleteField() }));
  await assertFails(updateDoc(ref, { lastLoginAt: serverTimestamp(), firstLoginAt: serverTimestamp() }));
  await assertFails(updateDoc(ref, { lastLoginAt: serverTimestamp(), role: 'admin' }));
  await assertSucceeds(updateDoc(ref, { lastLoginAt: serverTimestamp() }));
  const repeat = (await getDoc(ref)).data();
  assert.ok(repeat.firstLoginAt.isEqual(first.firstLoginAt));
  assert.ok(repeat.lastLoginAt.toMillis() >= first.lastLoginAt.toMillis());
});

function select(db, fields, references = {}) {
  const timestamp = serverTimestamp();
  const batch = writeBatch(db);
  batch.set(doc(db, 'mentorAssignments/mentor'), { menteeUid: 'mentee', assignedAt: timestamp, ...references });
  batch.update(doc(db, 'mentees/mentee'), {
    selectedMatchId: 'match', selectedMentorKey: 'mentor', selectedMentorRank: 1,
    selectedAt: timestamp, ...fields
  });
  batch.update(doc(db, 'matches/match'), { decision: 'selected' });
  return batch.commit();
}

function clear(fields = {}) {
  const batch = writeBatch(admin);
  batch.delete(doc(admin, 'mentorAssignments/mentor'));
  batch.update(doc(admin, 'mentees/mentee'), {
    selectedMatchId: deleteField(), selectedMentorKey: deleteField(), selectedMentorRank: deleteField(),
    selectedAt: deleteField(), ...fields
  });
  batch.update(doc(admin, 'matches/match'), { decision: 'pending' });
  return batch.commit();
}

for (const actor of ['admin', 'mentee']) {
  test(`${actor} records first observed selection and cannot reset it`, async () => {
    const db = actor === 'admin' ? admin : mentee;
    const ref = doc(db, 'mentees/mentee');
    await assertFails(updateDoc(ref, { firstSelectionAt: serverTimestamp() }));
    await assertFails(select(otherUser, { firstSelectionAt: serverTimestamp() }));
    await assertFails(select(db, { firstSelectionAt: historical }));
    await assertFails(select(db, { firstSelectionAt: serverTimestamp(), cohort: 'Other' }));
    await assertSucceeds(select(db, { firstSelectionAt: serverTimestamp() }));
    const first = (await getDoc(ref)).data();
    assert.ok(first.firstSelectionAt.isEqual(first.selectedAt));

    await assertFails(clear({ firstSelectionAt: deleteField() }));
    await assertSucceeds(clear());
    const cleared = (await getDoc(ref)).data();
    assert.equal(cleared.selectedAt, undefined);
    assert.ok(cleared.firstSelectionAt.isEqual(first.firstSelectionAt));

    await assertFails(select(db, { firstSelectionAt: serverTimestamp() }));
    await assertSucceeds(select(db, {}));
    const repeat = (await getDoc(ref)).data();
    assert.ok(repeat.firstSelectionAt.isEqual(first.firstSelectionAt));
    assert.ok(repeat.selectedAt.toMillis() >= first.selectedAt.toMillis());
    assert.equal(repeat.cohort, 'Pilot');
    assert.ok(repeat.createdAt.isEqual(historical));
  });
}


test('an additive assignment cannot forge its match ID or mentor UID', async () => {
  await environment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    const batch = writeBatch(db);
    batch.update(doc(db, 'matches/match'), { menteeUid: 'mentee', mentorUid: 'bound-mentor' });
    batch.set(doc(db, 'mentorBindings/mentor'), { uid: 'bound-mentor' });
    await batch.commit();
  });
  const first = { firstSelectionAt: serverTimestamp() };
  await assertFails(select(mentee, first, { matchId: 'different-match', mentorUid: 'bound-mentor' }));
  await assertFails(select(mentee, first, { matchId: 'match', mentorUid: 'forged-uid' }));
  await assertSucceeds(select(mentee, first, { matchId: 'match', mentorUid: 'bound-mentor' }));
  await assertSucceeds(clear());
});
