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
      'mentorAssignments/mentor-key': { menteeUid: 'mentee-uid', mentorUid: 'mentor-uid', matchId: 'match', assignedAt },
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
    await setDoc(doc(db, 'mentorAssignments/mentor-key'), { menteeUid: 'mentee-uid', mentorUid: 'mentor-uid', matchId: 'match', assignedAt });
    await updateDoc(doc(db, 'users/mentor-uid'), { mentorKey: 'revoked-key' });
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
    batch.set(doc(db, 'users/mentee-uid'), { role: 'mentee', selection: { matchId: 'match', mentorKey: 'mentor-key' } });
    batch.set(doc(db, 'menteeProfiles/mentee-uid'), { uid: 'mentee-uid', firstName: 'Approved', lastName: 'Name' });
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
  await assertFails(getDoc(doc(operator, 'users/mentor-uid')));
  await assertFails(approve(operator, invitationId, { recipient: 'obsolete@example.test' }));
  await privileged(db => updateDoc(doc(db, 'mentorAssignments/mentor-key'), { mentorUid: deleteField() }));
  await assertFails(approve(operator));
  await privileged(db => updateDoc(doc(db, 'mentorAssignments/mentor-key'), { mentorUid: 'mentor-uid' }));
  await assertFails(approve(operator, invitationId, { assignedAt: Timestamp.fromMillis(2000) }));
  await privileged(db => updateDoc(doc(db, 'users/mentee-uid'), { 'selection.mentorKey': 'other-key' }));
  await assertFails(approve(operator));
  await privileged(async db => {
    await updateDoc(doc(db, 'users/mentee-uid'), { 'selection.mentorKey': 'mentor-key' });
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

test('a canonical resend can use an original legacy receipt while the history copy stays read-only', async () => {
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
      kind: 'mentor', dispatchable: false, sourcePath: `mentorInvitations/${invitationId}`
    });
    batch.update(doc(db, 'mentorAssignments/mentor-key'), {
      invitationId, invitationState: 'sent', invitedAt: sentAt
    });
    await batch.commit();
  });
  await assertFails(updateDoc(doc(operator, 'invitations', invitationId), { dispatchable: true }));
  await assertSucceeds(getDoc(doc(operator, 'mentorInvitations', invitationId)));
  await assertFails(getDoc(doc(mentor, 'mentorInvitations', invitationId)));
  await privileged(db => updateDoc(doc(db, 'mentorInvitations', invitationId), { recipient: 'different@example.test' }));
  await assertFails(approve(operator, resend, { resendOf: invitationId }));
  await privileged(db => updateDoc(doc(db, 'mentorInvitations', invitationId), { recipient }));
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
  await assertSucceeds(getDoc(doc(mentee, 'mentees/mentee-uid')));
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
  await assertSucceeds(getDoc(doc(mentor, profile)));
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
  await assertSucceeds(getDoc(doc(mentee, path)));
  await assertFails(getDoc(doc(unrelated, path)));
  await assertFails(updateDoc(doc(mentee, path), { email: 'changed@example.test' }));
  await privileged(db => updateDoc(doc(db, 'mentorAssignments/mentor-key'), { assignedAt: Timestamp.fromMillis(2000) }));
  await assertFails(getDoc(doc(mentee, path)));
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
  await privileged(db => updateDoc(doc(db, profile), { goalsHe: 123 }));
  await assertFails(approve(operator));
  await privileged(db => updateDoc(doc(db, profile), { goalsHe: 'עברית' }));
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
