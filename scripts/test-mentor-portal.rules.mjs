import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { Timestamp, collection, deleteDoc, doc, getDoc, getDocs, serverTimestamp, setDoc, updateDoc, writeBatch } from 'firebase/firestore';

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
      'users/mentor-uid': { role: 'mentor', mentorKey: 'mentor-key' },
      'users/other-uid': { role: 'mentor', mentorKey: 'mentor-key' },
      'mentorBindings/mentor-key': { uid: 'mentor-uid' },
      'mentorAssignments/mentor-key': { menteeUid: 'mentee-uid', assignedAt },
      'mentorSharedProfiles/mentor-key': { menteeUid: 'mentee-uid', assignedAt, displayName: 'Approved name' },
      'mentees/mentee-uid': { email: 'private@example.test' },
      'mentees/mentor-uid': { email: 'legacy@example.test' }
    })) batch.set(doc(db, path), value);
    await batch.commit();
  });
});

test('only the bound mentor can read the approved profile by exact document path', async () => {
  const profile = 'mentorSharedProfiles/mentor-key';
  const other = environment.authenticatedContext('other-uid').firestore();
  await assertSucceeds(getDoc(doc(mentor, profile)));
  await assertFails(getDoc(doc(other, profile)));
  await assertFails(getDocs(collection(mentor, 'mentorSharedProfiles')));
  await assertFails(getDoc(doc(mentor, 'mentees/mentee-uid')));
  await assertFails(getDoc(doc(mentor, 'mentees/mentor-uid')));
  await assertFails(updateDoc(doc(mentor, 'users/mentor-uid'), { mentorKey: 'another-key' }));
  await assertFails(setDoc(doc(mentor, 'mentorBindings/another-key'), { uid: 'mentor-uid' }));
  await assertFails(updateDoc(doc(mentor, profile), { displayName: 'Unauthorized' }));
  await privileged(db => updateDoc(doc(db, profile), { privateNotes: 'Secret' }));
  await assertFails(getDoc(doc(mentor, profile)));
});

test('assignment replacement, removal and UID revocation invalidate profile access', async () => {
  const profile = doc(mentor, 'mentorSharedProfiles/mentor-key');
  await privileged(db => updateDoc(doc(db, 'mentorAssignments/mentor-key'), { assignedAt: Timestamp.fromMillis(2000) }));
  await assertFails(getDoc(profile));
  await privileged(db => deleteDoc(doc(db, 'mentorAssignments/mentor-key')));
  await assertFails(getDoc(profile));
  await privileged(async db => {
    await setDoc(doc(db, 'mentorAssignments/mentor-key'), { menteeUid: 'mentee-uid', assignedAt });
    await deleteDoc(doc(db, 'mentorBindings/mentor-key'));
  });
  await assertFails(getDoc(profile));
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
  await privileged(db => deleteDoc(doc(db, 'mentorSharedProfiles/mentor-key')));
  await assertFails(updateDoc(assignment, { lastPortalAccessAt: serverTimestamp() }));
});

const recipient = 'mentor@example.test';
const invitationId = 'invitation0000000001';

async function seedInvitationApproval() {
  await privileged(async db => {
    const batch = writeBatch(db);
    batch.set(doc(db, 'users/operator'), { role: 'admin', canApproveInvitations: true });
    batch.set(doc(db, 'users/ordinary-admin'), { role: 'admin' });
    batch.set(doc(db, 'users/denied-admin'), { role: 'admin', canApproveInvitations: false });
    batch.set(doc(db, 'users/string-permission-admin'), { role: 'admin', canApproveInvitations: 'true' });
    batch.set(doc(db, 'users/flagged-mentee'), { role: 'mentee', canApproveInvitations: true });
    batch.update(doc(db, 'mentees/mentee-uid'), { selectedMentorKey: 'mentor-key', firstName: 'Approved', lastName: 'Name' });
    batch.set(doc(db, 'adminMentors/mentor-key'), { mentorEmail: recipient });
    await batch.commit();
  });
}

function approve(db, id = invitationId, overrides = {}, profile) {
  const batch = writeBatch(db);
  if (profile) batch.set(doc(db, 'mentorSharedProfiles/mentor-key'), profile);
  batch.set(doc(db, 'mentorInvitations', id), {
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
  await assertFails(updateDoc(doc(operator, 'mentorAssignments/mentor-key'), {
    invitationId, invitationState: 'approved', invitationApprovedAt: serverTimestamp()
  }));
  await assertSucceeds(approve(operator));
  await assertFails(approve(operator, 'invitation0000000002'));
  await assertFails(updateDoc(doc(operator, 'mentorInvitations', invitationId), { state: 'sent' }));
  await assertFails(updateDoc(doc(operator, 'mentorAssignments/mentor-key'), { invitationState: 'sent' }));
  await assertFails(getDoc(doc(mentor, 'mentorInvitations', invitationId)));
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
  await assertFails(approve(operator, invitationId, { assignedAt: Timestamp.fromMillis(2000) }));
  await privileged(db => updateDoc(doc(db, 'mentees/mentee-uid'), { selectedMentorKey: 'other-key' }));
  await assertFails(approve(operator));
  await privileged(async db => {
    await updateDoc(doc(db, 'mentees/mentee-uid'), { selectedMentorKey: 'mentor-key' });
    await deleteDoc(doc(db, 'mentorSharedProfiles/mentor-key'));
  });
  await assertFails(approve(operator));
});

function automaticProfile(extra = {}) {
  return {
    menteeUid: 'mentee-uid', assignedAt, approvedAt: serverTimestamp(),
    displayName: 'Approved Name', ...extra
  };
}

test('confirmation creates a name-only profile and cannot publish other account data', async () => {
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
  await assertSucceeds(approve(operator, invitationId, {}, automaticProfile()));

  const profile = await assertSucceeds(getDoc(profileRef(mentor)));
  assert.equal(profile.get('displayName'), 'Approved Name');
  assert.equal(profile.get('email'), undefined);
  assert.equal(profile.get('goals'), undefined);
  await assertFails(setDoc(profileRef(operator), automaticProfile()));
  await privileged(db => updateDoc(doc(db, 'mentorAssignments/mentor-key'), { assignedAt: Timestamp.fromMillis(2000) }));
  await assertFails(getDoc(profileRef(mentor)));
});

test('confirmation reuses existing approved fields for the same assignment', async () => {
  await seedInvitationApproval();
  await privileged(db => updateDoc(doc(db, 'mentorSharedProfiles/mentor-key'), {
    sharedInterests: 'Approved shared interest', phone: '+12025550123'
  }));
  const operator = environment.authenticatedContext('operator').firestore();
  await assertFails(approve(operator, invitationId, {}, automaticProfile()));
  await assertSucceeds(approve(operator));
  const profile = await assertSucceeds(getDoc(doc(mentor, 'mentorSharedProfiles/mentor-key')));
  assert.equal(profile.get('sharedInterests'), 'Approved shared interest');
  assert.equal(profile.get('phone'), '+12025550123');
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
    batch.update(doc(db, 'mentorInvitations', invitationId), { state: 'sent', invitedAt: sentAt });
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
  await privileged(db => setDoc(doc(db, 'mentorAssignments/mentor-key'), {
    menteeUid: 'mentee-uid', assignedAt, invitationId, invitationState: 'sent', invitedAt: sentAt
  }));
  await assertSucceeds(approve(operator, resend, { resendOf: invitationId }));
  await assertFails(approve(operator, third, { resendOf: invitationId }));
  assert.equal((await getDoc(doc(operator, 'mentorAssignments/mentor-key'))).get('invitedAt').toMillis(), 5000);
});
