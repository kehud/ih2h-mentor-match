import assert from 'node:assert/strict';
import test from 'node:test';
import { Timestamp } from 'firebase-admin/firestore';
import { sharedProfileParity } from './shared-profile-parity.mjs';

const assignedAt = Timestamp.fromMillis(1000);
const assignment = { menteeUid: 'mentee', mentorUid: 'mentor', matchId: 'match', assignedAt };
const fixture = {
  mentorKey: 'mentor-key', assignment,
  mentor: { role: 'mentor', mentorKey: 'mentor-key' }, mentee: { role: 'mentee' },
  match: { menteeUid: 'mentee', mentorUid: 'mentor', mentorKey: 'mentor-key',
    decision: 'selected', matchedAreas: { en: ['Cycling'] } },
  legacy: { menteeUid: 'mentee', mentorUid: 'mentor', assignedAt, displayName: 'Fixture Name',
    email: 'fixture@example.test', matchReasonsEn: 'Approved reason' },
  disclosure: { assignedAt, matchId: 'match', approvedAt: assignedAt, email: 'fixture@example.test',
    matchReasonsEn: 'Approved reason' }
};

test('both directions reconcile a canonical name and recipient-specific disclosure', () => {
  for (const mentorFacing of [true, false]) {
    const profile = { uid: mentorFacing ? 'mentee' : 'mentor', firstName: 'Fixture', lastName: 'Name' };
    assert.deepEqual(sharedProfileParity({ ...fixture, mentorFacing, profile }), []);
  }
});

test('stale disclosure and private profile fields block retirement', () => {
  const parity = sharedProfileParity({ ...fixture, mentorFacing: true,
    profile: { uid: 'mentee', displayName: 'Fixture Name', privateNotes: 'Private' },
    disclosure: { ...fixture.disclosure, assignedAt: Timestamp.fromMillis(999) } });
  for (const field of ['uid', 'displayName', 'email', 'matchReasonsEn']) {
    assert.ok(parity.some(hold => hold.field === field));
  }
});

test('mentor-facing shared interests require the exact recipient disclosure even when match areas agree', () => {
  const legacy = { ...fixture.legacy, sharedInterestsEn: 'Cycling' };
  assert.ok(sharedProfileParity({ ...fixture, legacy, mentorFacing: true,
    profile: { uid: 'mentee', displayName: 'Fixture Name' } }).some(hold => hold.field === 'sharedInterestsEn'));
  assert.deepEqual(sharedProfileParity({ ...fixture, legacy, mentorFacing: true,
    disclosure: { ...fixture.disclosure, sharedInterestsEn: 'Cycling' },
    profile: { uid: 'mentee', displayName: 'Fixture Name' } }), []);
  assert.deepEqual(sharedProfileParity({ ...fixture, legacy, mentorFacing: false,
    profile: { uid: 'mentor', displayName: 'Fixture Name' } }), []);
});
