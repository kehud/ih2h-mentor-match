import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { Timestamp, collection, deleteDoc, deleteField, doc, getDoc, getDocs, query, serverTimestamp, setDoc, updateDoc, where, writeBatch } from 'firebase/firestore';

const assignedAt = Timestamp.fromMillis(1000);
let environment;
let mentor;

before(async () => {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'A local Firestore emulator is required.');
  environment = await initializeTestEnvironment({
    projectId: 'demo-mentor-portal',
    firestore: { rules: await readFile(new URL('../firestore.rules', import.meta.url), 'utf8') }
  });
  mentor = environment.authenticatedContext('mentor-uid').firestore();
});
after(async () => environment?.cleanup());

async function privileged(work) {
  await environment.withSecurityRulesDisabled(context => work(context.firestore()));
}

beforeEach(async () => {
  await environment.clearFirestore();
  await privileged(async db => {
    const batch = writeBatch(db);
    for (const [path, value] of Object.entries({
      'users/mentor-uid': { role: 'mentor', mentorKey: 'mentor-key', email: recipient },
      'users/other-uid': { role: 'mentor', mentorKey: 'mentor-key' },
      'mentorAssignments/mentor-key': { menteeUid: 'mentee-uid', mentorUid: 'mentor-uid', matchId: 'match', assignedAt, accessState: 'approved', accessFor },
      'users/mentee-uid': { role: 'mentee', selection: { matchId: 'match', mentorKey: 'mentor-key' } },
      'menteeProfiles/mentee-uid': { uid: 'mentee-uid', displayName: 'Approved name' },
      'matches/match': { menteeUid: 'mentee-uid', mentorUid: 'mentor-uid', mentorKey: 'mentor-key', decision: 'selected' },
      'mentorSharedProfiles/mentor-key': { menteeUid: 'mentee-uid', assignedAt, displayName: 'Approved name' },
      'mentees/mentee-uid': { email: 'private@example.test' },
      'mentees/mentor-uid': { email: 'legacy@example.test' }
    })) batch.set(doc(db, path), value);
    await batch.commit();
  });
});

test('selection alone denies profile and mentor details until an admin approves the exact assignment', async () => {
  await seedInvitationApproval();
  const assignment = 'mentorAssignments/mentor-key';
  const canonicalMentee = 'menteeProfiles/mentee-uid';
  const canonicalMentor = 'mentorProfiles/mentor-uid';
  const match = 'matches/match';
  const mentorView = match + '/mentorView/details';
  const menteeView = match + '/menteeView/details';
  const admin = environment.authenticatedContext('operator').firestore();
  const mentee = environment.authenticatedContext('mentee-uid').firestore();
  const other = environment.authenticatedContext('other-uid').firestore();
  await privileged(async db => {
    const batch = writeBatch(db);
    batch.update(doc(db, assignment), { accessState: deleteField(), accessFor: deleteField() });
    batch.set(doc(db, canonicalMentor), { uid: 'mentor-uid', displayName: 'Mentor', email: recipient });
    batch.update(doc(db, canonicalMentee), { phone: '+12025550123' });
    batch.set(doc(db, canonicalMentor + '/recommendationAccess/mentee-uid'), { matchId: 'match' });
    batch.set(doc(db, mentorView), { reasonsEn: ['Mentor reason'] });
    batch.set(doc(db, menteeView), { reasonsEn: ['Mentee reason'] });
    await batch.commit();
  });
  await assertSucceeds(getDoc(doc(mentee, match)));
  await assertSucceeds(getDoc(doc(mentee, menteeView)));
  await assertFails(getDoc(doc(mentee, canonicalMentor)));
  await assertFails(getDoc(doc(mentor, canonicalMentee)));
  await assertFails(getDoc(doc(mentor, mentorView)));
  await assertFails(getDoc(doc(mentor, 'mentorSharedProfiles/mentor-key')));
  await assertFails(getDoc(doc(mentee, 'menteeSharedMentorProfiles/mentor-key')));
  await assertFails(approve(admin));
  await assertFails(updateDoc(doc(mentee, assignment), grant('mentee-uid')));
  await assertFails(updateDoc(doc(mentor, assignment), grant('mentor-uid')));
  await assertFails(updateDoc(doc(admin, assignment), { ...grant('operator'), accessFor: { ...accessFor, matchId: 'other' } }));
  await assertSucceeds(updateDoc(doc(admin, assignment), grant('operator')));
  assert.equal((await assertSucceeds(getDoc(doc(mentee, canonicalMentor)))).get('email'), recipient);
  assert.equal((await assertSucceeds(getDoc(doc(mentor, canonicalMentee)))).get('phone'), '+12025550123');
  assert.deepEqual((await assertSucceeds(getDoc(doc(mentor, mentorView)))).get('reasonsEn'), ['Mentor reason']);
  await assertFails(getDoc(doc(mentor, match)));
  await assertFails(getDoc(doc(mentor, menteeView)));
  await assertFails(getDoc(doc(mentee, mentorView)));
  await assertFails(getDoc(doc(other, mentorView)));
  await assertFails(getDocs(collection(mentor, match + '/mentorView')));
  await assertFails(setDoc(doc(mentor, mentorView), { reasonsEn: ['Forged'] }));
  await assertSucceeds(updateDoc(doc(admin, assignment), grant('operator', 'revoked')));
  await assertFails(getDoc(doc(mentee, canonicalMentor)));
  await assertFails(getDoc(doc(mentor, mentorView)));
  await assertSucceeds(getDoc(doc(mentee, menteeView)));
  await assertSucceeds(updateDoc(doc(admin, assignment), grant('operator')));
  await privileged(db => updateDoc(doc(db, assignment), { assignedAt: Timestamp.fromMillis(2000) }));
  await assertFails(getDoc(doc(mentor, canonicalMentee)));
});

test('portal timestamps are server-stamped, preserve the first access, and require current approval', async () => {
  const assignment = doc(mentor, 'mentorAssignments/mentor-key');
  const user = doc(mentor, 'users/mentor-uid');
  await assertFails(updateDoc(user, { firstPortalAccessAt: serverTimestamp(), lastPortalAccessAt: serverTimestamp() }));
  const access = writeBatch(mentor);
  access.update(assignment, {
    portalAssignmentAt: assignedAt, portalMenteeUid: 'mentee-uid',
    firstPortalAccessAt: serverTimestamp(), lastPortalAccessAt: serverTimestamp()
  });
  access.update(user, { firstPortalAccessAt: serverTimestamp(), lastPortalAccessAt: serverTimestamp() });
  await assertSucceeds(access.commit());
  await assertFails(updateDoc(assignment, { firstPortalAccessAt: serverTimestamp(), lastPortalAccessAt: serverTimestamp() }));
  await assertFails(updateDoc(assignment, { menteeUid: 'other-uid', lastPortalAccessAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(assignment, { lastPortalAccessAt: serverTimestamp() }));
  await privileged(db => deleteDoc(doc(db, 'menteeProfiles/mentee-uid')));
  await assertFails(updateDoc(assignment, { lastPortalAccessAt: serverTimestamp() }));
});

const recipient = 'mentor@example.test';
const accessFor = { menteeUid: 'mentee-uid', mentorUid: 'mentor-uid', matchId: 'match', assignedAt };
const grant = (uid, state = 'approved') => ({ accessState: state, accessFor,
  accessChangedAt: serverTimestamp(), accessChangedBy: uid });
const invitationId = 'invitation0000000001';

async function seedInvitationApproval() {
  await privileged(async db => {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users/operator'), { role: 'admin', canApproveInvitations: true });
    batch.set(doc(db, 'users/ordinary-admin'), { role: 'admin' });
    batch.set(doc(db, 'users/denied-admin'), { role: 'admin', canApproveInvitations: false });
    batch.set(doc(db, 'users/string-permission-admin'), { role: 'admin', canApproveInvitations: 'true' });
    batch.set(doc(db, 'users/flagged-mentee'), { role: 'mentee', canApproveInvitations: true });
    batch.set(doc(db, 'users/mentee-uid'), { role: 'mentee', selection: { matchId: 'match', mentorKey: 'mentor-key' } });
    batch.set(doc(db, 'menteeProfiles/mentee-uid'), { uid: 'mentee-uid', firstName: 'Approved', lastName: 'Name' });
    batch.set(doc(db, 'matches/match'), {
      menteeUid: 'mentee-uid', mentorUid: 'mentor-uid', mentorKey: 'mentor-key', decision: 'selected'
    });
    batch.set(doc(db, 'adminMentors/mentor-key'), { mentorEmail: 'obsolete@example.test' });
    await batch.commit();
  });
}

function approve(db, id = invitationId, overrides = {}, profile, collectionName = 'invitations') {
  const batch = writeBatch(db);
  if (profile) batch.set(doc(db, 'mentorSharedProfiles/mentor-key'), profile);
  batch.set(doc(db, collectionName, id), {
    ...(collectionName === 'invitations' ? { kind: 'mentor', dispatchable: true } : {}),
    mentorKey: 'mentor-key', menteeUid: 'mentee-uid', assignedAt, recipient,
    approvedBy: 'operator', approvedAt: serverTimestamp(), state: 'approved', ...overrides
  });
  batch.update(doc(db, 'mentorAssignments/mentor-key'), {
    invitationId: id, invitationState: 'approved', invitationApprovedAt: serverTimestamp()
  });
  return batch.commit();
}

test('only an authorized operator can approve once and no client can mark delivery', async () => {
  await seedInvitationApproval();
  const operator = environment.authenticatedContext('operator').firestore();
  for (const uid of ['ordinary-admin', 'denied-admin', 'string-permission-admin', 'flagged-mentee']) {
    const client = environment.authenticatedContext(uid).firestore();
    await assertFails(approve(client, invitationId, { approvedBy: uid }));
  }
  await assertFails(approve(operator, invitationId, { recipient: 'redirect@example.test' }));
  await assertFails(approve(operator, invitationId, { dispatchable: false }));
  await assertFails(approve(operator, invitationId, {}, undefined, 'mentorInvitations'));
  await assertFails(updateDoc(doc(operator, 'mentorAssignments/mentor-key'), {
    invitationId, invitationState: 'approved', invitationApprovedAt: serverTimestamp()
  }));
  await assertSucceeds(approve(operator));
  await assertFails(approve(operator, 'invitation0000000002'));
  assert.equal((await getDoc(doc(operator, 'invitations', invitationId))).get('state'), 'approved');
  await assertFails(updateDoc(doc(operator, 'invitations', invitationId), { state: 'sent' }));
  await assertFails(updateDoc(doc(operator, 'mentorAssignments/mentor-key'), { invitationState: 'sent' }));
  await assertFails(getDoc(doc(mentor, 'invitations', invitationId)));
});

test('clients cannot grant approval or change roles through a login timestamp update', async () => {
  await seedInvitationApproval();
  for (const [uid, changes] of [
    ['ordinary-admin', { canApproveInvitations: true }],
    ['denied-admin', { canApproveInvitations: true }],
    ['flagged-mentee', { role: 'admin' }]
  ]) {
    const client = environment.authenticatedContext(uid).firestore();
    const user = doc(client, 'users', uid);
    await assertFails(updateDoc(user, { ...changes, lastLoginAt: serverTimestamp() }));
    await assertSucceeds(updateDoc(user, { lastLoginAt: serverTimestamp() }));
  }
});

test('approval requires the current assignment, saved selection and approved profile', async () => {
  await seedInvitationApproval();
  const operator = environment.authenticatedContext('operator').firestore();
  assert.equal((await assertSucceeds(getDoc(doc(operator, 'users/mentor-uid')))).get('email'), recipient);
  const admin = environment.authenticatedContext('ordinary-admin').firestore();
  const mentors = await assertSucceeds(getDocs(query(collection(admin, 'users'), where('role', '==', 'mentor'))));
  assert.equal(mentors.docs.find(user => user.id === 'mentor-uid').get('email'), recipient);
  for (const uid of ['mentee-uid', 'other-uid']) {
    const participant = environment.authenticatedContext(uid).firestore();
    await assertFails(getDoc(doc(participant, 'users/mentor-uid')));
    await assertFails(getDocs(query(collection(participant, 'users'), where('role', '==', 'mentor'))));
  }
  await assertFails(approve(operator, invitationId, { recipient: 'obsolete@example.test' }));
  await privileged(db => updateDoc(doc(db, 'mentorAssignments/mentor-key'), { mentorUid: deleteField() }));
  await assertFails(approve(operator));
  await privileged(db => updateDoc(doc(db, 'mentorAssignments/mentor-key'), { mentorUid: 'mentor-uid' }));
  await assertFails(approve(operator, invitationId, { assignedAt: Timestamp.fromMillis(2000) }));
  await privileged(db => updateDoc(doc(db, 'users/mentee-uid'), { 'selection.mentorKey': 'other-key' }));
  await assertFails(approve(operator));
  await privileged(async db => {
    await updateDoc(doc(db, 'users/mentee-uid'), { 'selection.mentorKey': 'mentor-key' });
    await deleteDoc(doc(db, 'menteeProfiles/mentee-uid'));
  });
  await assertFails(approve(operator));
});

function automaticProfile(extra = {}) {
  return {
    menteeUid: 'mentee-uid', assignedAt, approvedAt: serverTimestamp(),
    displayName: 'Approved Name', ...extra
  };
}

test('confirmation uses a canonical name without writing a legacy projection', async () => {
  await seedInvitationApproval();
  await privileged(db => deleteDoc(doc(db, 'mentorSharedProfiles/mentor-key')));
  const operator = environment.authenticatedContext('operator').firestore();
  const admin = environment.authenticatedContext('ordinary-admin').firestore();
  const profileRef = db => doc(db, 'mentorSharedProfiles/mentor-key');

  await assertFails(setDoc(profileRef(operator), automaticProfile()));
  await assertFails(approve(admin, invitationId, { approvedBy: 'ordinary-admin' }, automaticProfile()));
  await assertFails(approve(operator, invitationId, {}, automaticProfile({ displayName: 'private@example.test' })));
  await assertFails(approve(operator, invitationId, {}, automaticProfile({ email: 'private@example.test' })));
  await assertFails(approve(operator, invitationId, {}, automaticProfile({ goals: 'Private intake' })));
  await assertFails(approve(operator, invitationId, {}, automaticProfile()));
  await assertSucceeds(approve(operator));
  await assertFails(getDoc(profileRef(mentor)));
  await assertFails(getDoc(doc(mentor, 'matches/match')));
  const profile = await assertSucceeds(getDoc(doc(mentor, 'menteeProfiles/mentee-uid')));
  assert.equal(profile.get('firstName'), 'Approved');
  assert.equal(profile.get('email'), undefined);
  assert.equal(profile.get('goals'), undefined);
  await assertFails(setDoc(profileRef(operator), automaticProfile()));
  await privileged(db => updateDoc(doc(db, 'mentorAssignments/mentor-key'), { assignedAt: Timestamp.fromMillis(2000) }));
  await privileged(db => deleteDoc(doc(db, 'mentorAssignments/mentor-key')));
  await assertFails(getDoc(doc(mentor, 'menteeProfiles/mentee-uid')));
});

test('confirmation reuses existing approved fields for the same assignment', async () => {
  await seedInvitationApproval();
  await privileged(db => updateDoc(doc(db, 'mentorSharedProfiles/mentor-key'), {
    sharedInterests: 'Approved shared interest', phone: '+12025550123'
  }));
  const operator = environment.authenticatedContext('operator').firestore();
  await assertFails(approve(operator, invitationId, {}, automaticProfile()));
  await assertSucceeds(approve(operator));
  await assertFails(getDoc(doc(mentor, 'mentorSharedProfiles/mentor-key')));
  await privileged(async db => {
    const profile = await getDoc(doc(db, 'mentorSharedProfiles/mentor-key'));
    assert.equal(profile.get('sharedInterests'), 'Approved shared interest');
    assert.equal(profile.get('phone'), '+12025550123');
  });
});

test('only a confirmed resend can replace a successful job; an in-flight resend blocks another', async () => {
  await seedInvitationApproval();
  const operator = environment.authenticatedContext('operator').firestore();
  const resend = 'invitation0000000002';
  const third = 'invitation0000000003';
  await assertSucceeds(approve(operator));
  await assertFails(approve(operator, resend, { resendOf: invitationId }));
  const sentAt = Timestamp.fromMillis(5000);
  await privileged(async db => {
    const batch = writeBatch(db);
    batch.update(doc(db, 'invitations', invitationId), { state: 'sent', invitedAt: sentAt });
    batch.update(doc(db, 'mentorAssignments/mentor-key'), { invitationState: 'sent', invitedAt: sentAt });
    await batch.commit();
  });
  await assertFails(approve(operator, resend));
  await assertFails(approve(operator, resend, { resendOf: third }));
  const connected = {
    portalMenteeUid: 'mentee-uid', portalAssignmentAt: assignedAt, firstPortalAccessAt: sentAt
  };
  await privileged(db => updateDoc(doc(db, 'mentorAssignments/mentor-key'), connected));
  await assertFails(approve(operator, resend, { resendOf: invitationId }));
  await privileged(db => updateDoc(doc(db, 'mentorAssignments/mentor-key'), {
    portalMenteeUid: deleteField(),
    portalAssignmentAt: deleteField(),
    firstPortalAccessAt: deleteField()
  }));
  await assertSucceeds(approve(operator, resend, { resendOf: invitationId }));
  await assertFails(approve(operator, third, { resendOf: invitationId }));
  assert.equal((await getDoc(doc(operator, 'mentorAssignments/mentor-key'))).get('invitedAt').toMillis(), 5000);
});

test('a canonical history ID cannot be reused for a fresh approval', async () => {
  await seedInvitationApproval();
  const operator = environment.authenticatedContext('operator').firestore();
  await privileged(db => setDoc(doc(db, 'invitations', invitationId), {
    kind: 'mentor', dispatchable: false, history: 'archived'
  }));
  await assertFails(approve(operator));
  await assertFails(approve(operator, 'invitation0000000002', { sentReceipt: { state: 'sent' } }));
  await assertSucceeds(approve(operator, 'invitation0000000002'));
});

test('resend requires an immutable canonical sent receipt even when a legacy original exists', async () => {
  await seedInvitationApproval();
  const operator = environment.authenticatedContext('operator').firestore();
  const sentAt = Timestamp.fromMillis(5000);
  const resend = 'invitation0000000002';
  await privileged(async db => {
    const batch = writeBatch(db);
    batch.set(doc(db, 'mentorInvitations', invitationId), {
      mentorKey: 'mentor-key', menteeUid: 'mentee-uid', assignedAt, recipient, state: 'sent', invitedAt: sentAt
    });
    batch.set(doc(db, 'invitations', invitationId), {
      kind: 'mentor', dispatchable: false, recipientUid: 'mentor-uid', history: 'archived',
      sourcePath: `mentorInvitations/${invitationId}`
    });
    batch.update(doc(db, 'mentorAssignments/mentor-key'), {
      invitationId, invitationState: 'sent', invitedAt: sentAt
    });
    await batch.commit();
  });
  await assertFails(updateDoc(doc(operator, 'invitations', invitationId), { dispatchable: true }));
  await assertFails(getDoc(doc(operator, 'mentorInvitations', invitationId)));
  await assertFails(getDoc(doc(mentor, 'mentorInvitations', invitationId)));
  await assertFails(approve(operator, resend, { resendOf: invitationId }));
  const sentReceipt = { mentorKey: 'mentor-key', menteeUid: 'mentee-uid', assignedAt,
    recipient, state: 'sent', invitedAt: sentAt, messageId: 'original', sender: 'operator@example.test' };
  await assertFails(updateDoc(doc(operator, 'invitations', invitationId), { sentReceipt }));
  await privileged(db => deleteDoc(doc(db, 'mentorInvitations', invitationId)));
  for (const change of [{ recipient: 'different@example.test' }, { state: 'failed' },
    { assignedAt: Timestamp.fromMillis(0) }, { menteeUid: 'other' }, { mentorKey: 'other' }]) {
    await privileged(db => updateDoc(doc(db, 'invitations', invitationId), { sentReceipt: { ...sentReceipt, ...change } }));
    await assertFails(approve(operator, resend, { resendOf: invitationId }));
  }
  await privileged(db => updateDoc(doc(db, 'invitations', invitationId), { sentReceipt, recipientUid: 'other' }));
  await assertFails(approve(operator, resend, { resendOf: invitationId }));
  await privileged(db => updateDoc(doc(db, 'invitations', invitationId), { recipientUid: 'mentor-uid' }));
  await assertSucceeds(approve(operator, resend, { resendOf: invitationId }));
  assert.equal((await getDoc(doc(operator, 'invitations', invitationId))).get('dispatchable'), false);
});

test('UID profiles allow exact reads for the matching role and admins, with trusted-only writes', async () => {
  await seedInvitationApproval();
  await privileged(async db => {
    await setDoc(doc(db, 'users/mentee-uid'), { role: 'mentee' });
    await setDoc(doc(db, 'mentorProfiles/mentor-uid'), { uid: 'mentor-uid', displayName: 'Mentor' });
    await setDoc(doc(db, 'menteeProfiles/mentee-uid'), { uid: 'mentee-uid', firstName: 'Mentee' });
    await setDoc(doc(db, 'mentorProfiles/other-uid'), { uid: 'mentor-uid' });
    await setDoc(doc(db, 'menteeProfiles/mentor-uid'), { uid: 'mentor-uid' });
    await deleteDoc(doc(db, 'mentorAssignments/mentor-key'));
  });
  const mentee = environment.authenticatedContext('mentee-uid').firestore();
  const admin = environment.authenticatedContext('ordinary-admin').firestore();
  const other = environment.authenticatedContext('other-uid').firestore();
  const guest = environment.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(mentor, 'mentorProfiles/mentor-uid')));
  await assertSucceeds(getDoc(doc(mentee, 'menteeProfiles/mentee-uid')));
  await assertFails(getDoc(doc(mentee, 'mentees/mentee-uid')));
  await assertSucceeds(getDoc(doc(admin, 'mentorProfiles/mentor-uid')));
  await assertSucceeds(getDoc(doc(admin, 'menteeProfiles/mentee-uid')));
  await assertFails(getDoc(doc(mentor, 'menteeProfiles/mentee-uid')));
  await assertFails(getDoc(doc(mentee, 'mentorProfiles/mentor-uid')));
  await assertFails(getDoc(doc(mentor, 'menteeProfiles/mentor-uid')));
  await assertFails(getDoc(doc(other, 'mentorProfiles/other-uid')));
  await assertFails(getDoc(doc(guest, 'mentorProfiles/mentor-uid')));
  await assertFails(getDocs(collection(admin, 'mentorProfiles')));
  await assertFails(updateDoc(doc(mentor, 'mentorProfiles/mentor-uid'), { uid: 'other-uid' }));
  await assertFails(updateDoc(doc(admin, 'menteeProfiles/mentee-uid'), { firstName: 'Changed' }));

  await privileged(db => setDoc(doc(db, 'passwordResetSessions/mentor-uid'), { authAfter: 4102444800 }));
  await assertFails(getDoc(doc(mentor, 'mentorProfiles/mentor-uid')));
});

test('migrated assignments support approval and portal access and reject stale or conflicting UID bindings', async () => {
  await seedInvitationApproval();
  const assignment = 'mentorAssignments/mentor-key';
  const profile = 'mentorSharedProfiles/mentor-key';
  const canonicalProfile = 'menteeProfiles/mentee-uid';
  await privileged(async db => {
    const batch = writeBatch(db);
    batch.update(doc(db, assignment), { mentorUid: 'mentor-uid', matchId: 'match' });
    batch.update(doc(db, profile), { mentorUid: 'mentor-uid' });
    await batch.commit();
  });
  const other = environment.authenticatedContext('other-uid').firestore();
  const operator = environment.authenticatedContext('operator').firestore();
  await assertSucceeds(getDoc(doc(mentor, assignment)));
  await assertFails(getDoc(doc(mentor, profile)));
  await assertFails(getDoc(doc(other, assignment)));
  await assertFails(getDoc(doc(other, profile)));
  await assertSucceeds(approve(operator));
  await assertFails(updateDoc(doc(mentor, assignment), { mentorUid: 'other-uid' }));
  await assertSucceeds(updateDoc(doc(mentor, assignment), {
    portalAssignmentAt: assignedAt, portalMenteeUid: 'mentee-uid',
    firstPortalAccessAt: serverTimestamp(), lastPortalAccessAt: serverTimestamp()
  }));

  await privileged(db => updateDoc(doc(db, profile), { mentorUid: 'other-uid' }));
  await assertFails(getDoc(doc(mentor, profile)));
  await assertSucceeds(getDoc(doc(mentor, canonicalProfile)));
  await assertSucceeds(updateDoc(doc(mentor, assignment), { lastPortalAccessAt: serverTimestamp() }));

  await privileged(db => deleteDoc(doc(db, canonicalProfile)));
  await assertFails(getDoc(doc(mentor, canonicalProfile)));
  await assertFails(updateDoc(doc(mentor, assignment), { lastPortalAccessAt: serverTimestamp() }));
  await privileged(async db => {
    const batch = writeBatch(db);
    batch.update(doc(db, assignment), { mentorUid: 'other-uid' });
    batch.update(doc(db, profile), { mentorUid: 'other-uid' });
    batch.set(doc(db, canonicalProfile), { uid: 'mentee-uid', displayName: 'Approved Name' });
    await batch.commit();
  });
  await assertFails(getDoc(doc(mentor, assignment)));
  await assertFails(getDoc(doc(mentor, profile)));
  await assertFails(getDoc(doc(mentor, canonicalProfile)));
  await assertFails(updateDoc(doc(mentor, assignment), { lastPortalAccessAt: serverTimestamp() }));

  await privileged(async db => {
    const batch = writeBatch(db);
    batch.update(doc(db, assignment), { mentorUid: 'mentor-uid', assignedAt: Timestamp.fromMillis(2000) });
    batch.update(doc(db, profile), { mentorUid: 'mentor-uid' });
    await batch.commit();
  });
  await assertFails(getDoc(doc(mentor, profile)));
  await assertFails(updateDoc(doc(mentor, assignment), { lastPortalAccessAt: serverTimestamp() }));
  await privileged(db => deleteDoc(doc(db, assignment)));
  await assertFails(getDoc(doc(mentor, profile)));
  await assertFails(getDoc(doc(mentor, canonicalProfile)));
});

test('unified history is operator-only and clients cannot access intake or the migration journal', async () => {
  await seedInvitationApproval();
  await privileged(async db => {
    const batch = writeBatch(db);
    batch.set(doc(db, 'invitations/copied-job'), { kind: 'mentor', dispatchable: false });
    batch.set(doc(db, 'privateIntake/mentor-uid'), { uid: 'mentor-uid' });
    batch.set(doc(db, 'privateIntake/mentor-uid/imports/v2'), { source: 'workbook' });
    batch.set(doc(db, 'architectureMigrationJournal/run'), { state: 'applied' });
    await batch.commit();
  });
  const operator = environment.authenticatedContext('operator').firestore();
  await assertSucceeds(getDoc(doc(operator, 'invitations/copied-job')));
  await assertFails(getDocs(collection(operator, 'invitations')));
  await assertFails(updateDoc(doc(operator, 'invitations/copied-job'), { dispatchable: true }));
  await assertFails(setDoc(doc(operator, 'invitations/new-job'), { state: 'approved' }));
  for (const uid of ['ordinary-admin', 'denied-admin', 'string-permission-admin', 'flagged-mentee', 'mentor-uid']) {
    const client = environment.authenticatedContext(uid).firestore();
    await assertFails(getDoc(doc(client, 'invitations/copied-job')));
  }
  for (const client of [operator, mentor]) {
    await assertFails(getDoc(doc(client, 'privateIntake/mentor-uid')));
    await assertFails(getDoc(doc(client, 'privateIntake/mentor-uid/imports/v2')));
    await assertFails(setDoc(doc(client, 'privateIntake/mentor-uid'), { uid: 'mentor-uid' }));
    await assertFails(getDoc(doc(client, 'architectureMigrationJournal/run')));
    await assertFails(deleteDoc(doc(client, 'architectureMigrationJournal/run')));
  }
});


test('the current mentee match query uses canonical ownership and ignores the legacy alias', async () => {
  await privileged(async db => {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users/mentee-uid'), { role: 'mentee' });
    batch.delete(doc(db, 'matches/match'));
    batch.set(doc(db, 'matches/legacy'), { menteeId: 'mentee-uid', mentorKey: 'mentor-key' });
    batch.set(doc(db, 'matches/migrated'), {
      menteeId: 'mentee-uid', mentorKey: 'mentor-key', menteeUid: 'mentee-uid', mentorUid: 'mentor-uid'
    });
    batch.set(doc(db, 'matches/other-owner'), {
      menteeId: 'mentee-uid', mentorKey: 'mentor-key', menteeUid: 'another-mentee'
    });
    await batch.commit();
  });
  const mentee = environment.authenticatedContext('mentee-uid').firestore();
  const matches = collection(mentee, 'matches');
  const snapshot = await assertSucceeds(getDocs(query(matches, where('menteeUid', '==', 'mentee-uid'))));
  assert.deepEqual(snapshot.docs.map(match => match.id).sort(), ['migrated']);
  await assertFails(getDoc(doc(mentee, 'matches/other-owner')));
  await assertFails(getDoc(doc(mentee, 'matches/legacy')));
  await assertFails(getDoc(doc(mentor, 'matches/migrated')));
  await assertFails(updateDoc(doc(mentee, 'matches/migrated'), { mentorUid: 'other-uid' }));
});

test('mentees can query only their own assignments and read only current approved mentor contact', async () => {
  const path = 'menteeSharedMentorProfiles/mentor-key';
  await privileged(async db => {
    const batch = writeBatch(db);
    batch.update(doc(db, 'mentorAssignments/mentor-key'), { mentorUid: 'mentor-uid', matchId: 'match' });
    batch.set(doc(db, path), { menteeUid: 'mentee-uid', mentorUid: 'mentor-uid',
      assignedAt, approvedAt: assignedAt, displayName: 'Approved Mentor', email: 'mentor@example.test' });
    await batch.commit();
  });
  const mentee = environment.authenticatedContext('mentee-uid').firestore();
  const unrelated = environment.authenticatedContext('another-mentee').firestore();
  const assignments = collection(mentee, 'mentorAssignments');
  const owned = await assertSucceeds(getDocs(query(assignments, where('menteeUid', '==', 'mentee-uid'))));
  assert.deepEqual(owned.docs.map(item => item.id), ['mentor-key']);
  await assertFails(getDocs(assignments));
  await assertFails(getDocs(query(assignments, where('menteeUid', '==', 'another-mentee'))));
  await assertFails(getDocs(query(collection(mentor, 'mentorAssignments'), where('menteeUid', '==', 'mentee-uid'))));
  await assertFails(getDoc(doc(mentee, path)));
  await assertFails(getDoc(doc(unrelated, path)));
  await assertFails(updateDoc(doc(mentee, path), { email: 'changed@example.test' }));
  await privileged(db => updateDoc(doc(db, 'mentorAssignments/mentor-key'), { assignedAt: Timestamp.fromMillis(2000) }));
  await assertFails(getDoc(doc(mentee, path)));
});

test('shared interests are readable only by the current assigned mentor through their disclosure', async () => {
  await seedInvitationApproval();
  const assignment = 'mentorAssignments/mentor-key';
  const path = assignment + '/disclosures/mentor-uid';
  const shared = { matchId: 'match', assignedAt, approvedAt: assignedAt, sharedInterestsEn: 'Cycling',
    sharedInterestsHe: 'רכיבה', matchReasonsEn: 'Mentor-facing reason' };
  await privileged(db => setDoc(doc(db, path), shared));
  const mentee = environment.authenticatedContext('mentee-uid').firestore();
  const otherMentor = environment.authenticatedContext('other-uid').firestore();
  assert.equal((await assertSucceeds(getDoc(doc(mentor, path)))).get('sharedInterestsEn'), 'Cycling');
  await assertFails(getDoc(doc(mentor, 'matches/match')));
  await assertFails(getDoc(doc(otherMentor, path)));
  await assertFails(getDoc(doc(mentee, path)));
  await assertFails(updateDoc(doc(mentor, path), { sharedInterestsEn: 'Unauthorized' }));
  await privileged(db => setDoc(doc(db, assignment + '/disclosures/mentee-uid'), shared));
  await assertFails(getDoc(doc(mentee, assignment + '/disclosures/mentee-uid')));
  await privileged(db => updateDoc(doc(db, path), { matchId: 'different-match' }));
  await assertFails(getDoc(doc(mentor, path)));
  await privileged(async db => {
    await updateDoc(doc(db, path), { matchId: 'match' });
    await updateDoc(doc(db, assignment), { assignedAt: Timestamp.fromMillis(2000) });
  });
  await assertFails(getDoc(doc(mentor, path)));
});

test('approval and portal updates accept a fully populated bilingual projection with disjoint write fields', async () => {
  await seedInvitationApproval();
  const profile = 'mentorSharedProfiles/mentor-key';
  const assignment = 'mentorAssignments/mentor-key';
  await privileged(async db => {
    const translations = Object.fromEntries(
      ['personalBackground', 'professionalBackground', 'goals', 'interests', 'hobbies', 'matchReasons', 'sharedInterests']
        .flatMap(field => [[field, 'Legacy value'], [field + 'En', 'English'], [field + 'He', 'עברית']])
    );
    await updateDoc(doc(db, profile), {
      ...translations, summaryEn: 'Summary', summaryHe: 'סקירה', email: 'public@example.test', phone: '+972501234567'
    });
  });
  const operator = environment.authenticatedContext('operator').firestore();
  await privileged(db => updateDoc(doc(db, 'menteeProfiles/mentee-uid'), { privateNotes: 'Private' }));
  await assertFails(approve(operator));
  await privileged(db => updateDoc(doc(db, 'menteeProfiles/mentee-uid'), { privateNotes: deleteField() }));
  await assertSucceeds(approve(operator));
  await assertFails(updateDoc(doc(mentor, assignment), {
    invitationState: 'sent', portalAssignmentAt: assignedAt, portalMenteeUid: 'mentee-uid',
    firstPortalAccessAt: serverTimestamp(), lastPortalAccessAt: serverTimestamp()
  }));
  await assertSucceeds(updateDoc(doc(mentor, assignment), {
    portalAssignmentAt: assignedAt, portalMenteeUid: 'mentee-uid',
    firstPortalAccessAt: serverTimestamp(), lastPortalAccessAt: serverTimestamp()
  }));
});
