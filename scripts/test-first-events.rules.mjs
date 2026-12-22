import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { Timestamp, deleteDoc, deleteField, doc, getDoc, serverTimestamp, updateDoc, writeBatch } from 'firebase/firestore';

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
    batch.set(doc(db, 'users/mentee'), { role: 'mentee', lastLoginAt: historical, createdAt: historical });
    batch.set(doc(db, 'mentees/mentee'), {
      cohort: 'Pilot', createdAt: historical, selectedMatchId: 'historical-match', selectedMentorKey: 'historical-mentor'
    });
    batch.set(doc(db, 'matches/match'), { menteeUid: 'mentee', mentorKey: 'mentor', rank: 1, decision: 'pending' });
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

const selection = { matchId: 'match', mentorKey: 'mentor' };

function select(db, fields, references = {}, lock = selection) {
  const timestamp = serverTimestamp();
  const batch = writeBatch(db);
  batch.set(doc(db, 'mentorAssignments/mentor'), {
    menteeUid: 'mentee', assignedAt: timestamp, matchId: 'match', ...references
  });
  batch.update(doc(db, 'matches/match'), { decision: 'selected' });
  if (lock) batch.update(doc(db, 'users/mentee'), { selection: lock, ...fields });
  return batch.commit();
}

function clear(fields = {}, clearLock = true) {
  const batch = writeBatch(admin);
  batch.delete(doc(admin, 'mentorAssignments/mentor'));
  batch.update(doc(admin, 'matches/match'), { decision: 'pending' });
  if (clearLock) batch.update(doc(admin, 'users/mentee'), { selection: deleteField(), ...fields });
  return batch.commit();
}

for (const actor of ['admin', 'mentee']) {
  test(`${actor} records first observed selection and cannot reset it`, async () => {
    const db = actor === 'admin' ? admin : mentee;
    const ref = doc(db, 'users/mentee');
    await assertFails(updateDoc(ref, { firstSelectionAt: serverTimestamp() }));
    await assertFails(select(otherUser, { firstSelectionAt: serverTimestamp() }));
    await assertFails(select(db, { firstSelectionAt: historical }));
    await assertFails(select(db, { firstSelectionAt: serverTimestamp(), cohort: 'Other' }));
    await assertSucceeds(select(db, { firstSelectionAt: serverTimestamp() }));
    assert.deepEqual((await getDoc(doc(db, 'users/mentee'))).get('selection'), selection);
    const first = (await getDoc(ref)).data();
    assert.ok(first.firstSelectionAt.isEqual((await getDoc(doc(db, 'mentorAssignments/mentor'))).get('assignedAt')));

    await assertFails(clear({ firstSelectionAt: deleteField() }));
    await assertSucceeds(clear());
    assert.equal((await getDoc(doc(db, 'users/mentee'))).get('selection'), undefined);
    const cleared = (await getDoc(ref)).data();
    assert.ok(cleared.firstSelectionAt.isEqual(first.firstSelectionAt));

    await assertFails(select(db, { firstSelectionAt: serverTimestamp() }));
    await assertSucceeds(select(db, {}));
    const repeat = (await getDoc(ref)).data();
    assert.ok(repeat.firstSelectionAt.isEqual(first.firstSelectionAt));
    await assertFails(getDoc(doc(db, 'mentees/mentee')));
    await environment.withSecurityRulesDisabled(async context => {
      const legacy = await getDoc(doc(context.firestore(), 'mentees/mentee'));
      assert.equal(legacy.get('cohort'), 'Pilot');
      assert.equal(legacy.get('selectedMatchId'), 'historical-match');
      assert.equal(legacy.get('selectedMentorKey'), 'historical-mentor');
    });
    assert.ok(repeat.createdAt.isEqual(historical));
  });
}


test('an additive assignment cannot forge its match ID or mentor UID', async () => {
  await environment.withSecurityRulesDisabled(async context => {
    const db = context.firestore();
    const batch = writeBatch(db);
    batch.update(doc(db, 'matches/match'), { menteeUid: 'mentee', mentorUid: 'bound-mentor' });
    batch.set(doc(db, 'users/bound-mentor'), { role: 'mentor', mentorKey: 'mentor' });
    await batch.commit();
  });
  const first = { firstSelectionAt: serverTimestamp() };
  await assertFails(select(mentee, first, { matchId: 'different-match', mentorUid: 'bound-mentor' }));
  await assertFails(select(mentee, first, { matchId: 'match', mentorUid: 'forged-uid' }));
  await assertSucceeds(select(mentee, first, { matchId: 'match', mentorUid: 'bound-mentor' }));
  await assertSucceeds(clear());
});


test('selection and clear reject incomplete or mismatched canonical locks', async () => {
  const user = doc(mentee, 'users/mentee');
  const first = { firstSelectionAt: serverTimestamp() };
  await assertFails(updateDoc(user, { selection }));
  await assertFails(select(mentee, first, {}, null));
  await assertFails(select(mentee, first, {}, { ...selection, matchId: 'other-match' }));
  assert.equal((await getDoc(user)).get('selection'), undefined);
  assert.equal((await getDoc(doc(mentee, 'matches/match'))).get('decision'), 'pending');

  await assertSucceeds(select(mentee, first));
  await assertFails(updateDoc(doc(admin, 'users/mentee'), { selection: deleteField() }));
  await assertFails(clear({}, false));
  assert.deepEqual((await getDoc(user)).get('selection'), selection);
  assert.equal((await getDoc(doc(mentee, 'matches/match'))).get('decision'), 'selected');
  await assertSucceeds(clear());
});

test('legacy mentee data alone grants neither selection nor match reads', async () => {
  await environment.withSecurityRulesDisabled(context => deleteDoc(doc(context.firestore(), 'users/mentee')));
  await assertFails(select(mentee, { firstSelectionAt: serverTimestamp() }, {}, null));
  await assertFails(getDoc(doc(mentee, 'matches/match')));
  await assertFails(clear({}, false));
});

test('feedback requires a canonical counter in the same commit and respects the cap', async () => {
  const match = doc(mentee, 'matches/match');
  const user = doc(mentee, 'users/mentee');
  await assertFails(updateDoc(match, { decision: 'passed' }));
  await assertFails(updateDoc(doc(mentee, 'mentees/mentee'), { feedbackActionCount: 1 }));
  for (let count = 1; count <= 6; count++) {
    const batch = writeBatch(mentee);
    batch.update(match, { decision: count % 2 ? 'passed' : 'pending' });
    batch.update(user, { feedbackActionCount: count });
    await (count <= 5 ? assertSucceeds(batch.commit()) : assertFails(batch.commit()));
  }
  assert.equal((await getDoc(user)).get('feedbackActionCount'), 5);
  assert.equal((await getDoc(match)).get('decision'), 'passed');
});
