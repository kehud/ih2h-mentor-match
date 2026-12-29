import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Timestamp } from 'firebase-admin/firestore';
import { appUrl } from './email/password-setup-link.mjs';
import { mentorInvitation } from './email/mentor-invitation.mjs';
import { deliverInvitation, isRetryable } from './mentor-invitations.mjs';
import { encode } from './migration-recovery.mjs';

const id = 'invitation0000000001';
const jobPath = `invitations/${id}`;
const assignmentPath = 'mentorAssignments/mentor-key';
const assignedAt = Timestamp.fromMillis(1000);
const recipient = 'mentor@example.test';
const from = 'operator@example.test';
const setupLink = `${appUrl}password-setup#mode=resetPassword&oobCode=test&apiKey=test`;

function fixture(sendStatus = 'successful') {
  const records = new Map([
    [jobPath, { mentorKey: 'mentor-key', menteeUid: 'mentee', assignedAt, approvedBy: 'operator', kind: 'mentor', dispatchable: true,
      recipient, state: 'approved' }],
    [assignmentPath, { menteeUid: 'mentee', mentorUid: 'mentor-uid', matchId: 'selected-match', accessState: 'approved', assignedAt, invitationId: id,
      accessFor: { menteeUid: 'mentee', mentorUid: 'mentor-uid', matchId: 'selected-match', assignedAt } }],
    ['users/mentee', { role: 'mentee', selection: { mentorKey: 'mentor-key', matchId: 'selected-match' } }],
    ['menteeProfiles/mentee', { uid: 'mentee', displayName: 'Private Name' }],
    ['users/mentor-uid', { role: 'mentor', mentorKey: 'mentor-key', email: recipient }],
    ['mentorProfiles/mentor-uid', { uid: 'mentor-uid', displayName: 'Approved Mentor' }],
    ['matches/selected-match', { menteeUid: 'mentee', mentorUid: 'mentor-uid', mentorKey: 'mentor-key', decision: 'selected' }],
    ['users/operator', { role: 'admin', canApproveInvitations: true }]
  ]);
  const accounts = new Map();
  const deliveries = [];
  const userNotFound = Object.assign(new Error(), { code: 'auth/user-not-found' });
  const passwordAccount = (uid, email) => ({ uid, email, providerData: [{ providerId: 'password' }] });
  const snapshot = key => ({
    data: () => records.get(key), get: field => field.split('.').reduce((value, part) => value?.[part], records.get(key)), exists: records.has(key)
  });
  accounts.set('mentor-uid', passwordAccount('mentor-uid', recipient));
  const db = {
    doc: path => ({ path }),
    collection: name => ({
      doc: id => ({ id, path: `${name}/${id}` }),
      where: (field, operator, values) => ({ name, field, operator, values })
    }),
    async runTransaction(work) {
      const writes = [];
      const result = await work({
        get: async ref => ref.path ? snapshot(ref.path) : {
          docs: [...records.keys()].filter(key => key.startsWith(ref.name + '/')
            && ref.values.includes(snapshot(key).get(ref.field))).map(key => ({ ...snapshot(key), id: key.split('/')[1] }))
        },
        getAll: async (...refs) => refs.map(ref => snapshot(ref.path)),
        create: (ref, data) => writes.push(() => records.set(ref.path, data)),
        update: (ref, data) => writes.push(() => records.set(ref.path, { ...records.get(ref.path), ...data }))
      });
      writes.forEach(write => write());
      return result;
    }
  };
  const auth = {
    async getUserByEmail(email) {
      const account = [...accounts.values()].find(entry => entry.email === email);
      if (!account) throw userNotFound;
      return account;
    },
    async getUser(uid) {
      if (!accounts.has(uid)) throw userNotFound;
      return accounts.get(uid);
    },
    async createUser({ uid, email }) {
      const account = passwordAccount(uid, email);
      accounts.set(uid, account);
      return account;
    }
  };
  const options = {
    db, auth, id, from, generateLink: async () => setupLink,
    prepare: async () => async raw => {
      assert.equal(records.get(jobPath).state, 'sending');
      deliveries.push(raw);
      return { status: sendStatus };
    }
  };
  return { options, records, accounts, deliveries, passwordAccount };
}

test('definitive failures retry with the same account and a successful invite cannot send twice', async () => {
  const state = fixture('failed');
  assert.equal(await deliverInvitation(state.options), 'failed');
  assert.equal(await deliverInvitation({
    ...state.options, prepare: async () => async () => ({ status: 'successful' })
  }), 'sent');
  assert.equal(state.accounts.size, 1);
  assert.equal(state.records.get(assignmentPath).invitationState, 'sent');
  await assert.rejects(deliverInvitation(state.options), /already claimed, sent/);
});

test('an explicit resend generates a fresh link for the existing bound account', async () => {
  const state = fixture();
  let linksGenerated = 0;
  const options = {
    ...state.options,
    generateLink: async () => setupLink.replace('oobCode=test', 'oobCode=code-' + ++linksGenerated)
  };
  assert.equal(await deliverInvitation(options), 'sent');
  const account = [...state.accounts.values()][0];
  const first = Timestamp.fromMillis(3000);
  const previous = state.records.get(jobPath);
  const resendId = 'invitation0000000002';
  state.records.set(`invitations/${resendId}`, {
    mentorKey: previous.mentorKey, menteeUid: previous.menteeUid, assignedAt: previous.assignedAt,
    recipient, approvedBy: 'operator', state: 'approved', kind: 'mentor', dispatchable: true, resendOf: id
  });
  state.records.set(assignmentPath, {
    ...state.records.get(assignmentPath), invitationId: resendId, invitationState: 'approved',
    firstInvitedAt: first, invitedAt: first
  });
  const resend = {
    ...options, id: resendId,
    prepare: async () => async () => ({ status: 'successful' })
  };
  assert.equal(await deliverInvitation(resend), 'sent');
  assert.equal(linksGenerated, 2);
  assert.deepEqual([...state.accounts.values()], [account]);
  assert.equal(state.records.get(assignmentPath).firstInvitedAt, first);
  await assert.rejects(deliverInvitation(resend), /already claimed, sent/);
});

test('historical resend requires a verified canonical receipt and never dispatches the archive', async () => {
  const state = fixture();
  const originalId = 'invitation0000000002';
  const path = 'invitations/' + originalId;
  const job = state.records.get(jobPath);
  const sentReceipt = { state: 'sent', assignedAt, mentorKey: job.mentorKey, menteeUid: job.menteeUid,
    recipient, invitedAt: Timestamp.fromMillis(3000), messageId: 'original', sender: from };
  const source = { ...sentReceipt, reservedUid: 'mentor-uid' };
  const archive = { kind: 'mentor', dispatchable: false, recipientUid: 'mentor-uid',
    history: JSON.stringify(encode(source)), sentReceipt };
  state.records.set(jobPath, { ...job, resendOf: originalId });
  state.records.set(assignmentPath, { ...state.records.get(assignmentPath), invitedAt: sentReceipt.invitedAt });
  state.records.set('mentorInvitations/' + originalId, source);
  await assert.rejects(deliverInvitation(state.options), /Resend must refer/);
  state.records.delete('mentorInvitations/' + originalId);
  for (const patch of [{ sentReceipt: undefined }, { history: 'invalid' }, { recipientUid: 'other' },
    { sentReceipt: { ...sentReceipt, recipient: 'wrong@example.test' } },
    { sentReceipt: { ...sentReceipt, assignedAt: Timestamp.fromMillis(2000) } }]) {
    state.records.set(path, { ...archive, ...patch });
    await assert.rejects(deliverInvitation(state.options), /Resend must refer/);
  }
  state.records.set(path, archive);
  await assert.rejects(deliverInvitation({ ...state.options, id: originalId }), /Historical copies/);
  assert.equal(await deliverInvitation(state.options), 'sent');
  await assert.rejects(deliverInvitation(state.options), /already claimed/);
  assert.equal(state.deliveries.length, 1);
  assert.equal(state.records.get(path), archive);
});

test('a resend is blocked if the mentor connects before or during preparation', async () => {
  for (const connectDuringPreparation of [false, true]) {
    const state = fixture();
    const originalId = 'invitation0000000002';
    const original = state.records.get(jobPath);
    state.records.set(`invitations/${originalId}`, { ...original, state: 'sent' });
    state.records.set(jobPath, { ...original, resendOf: originalId });
    const account = state.passwordAccount('mentor-uid', recipient);
    state.accounts.set(account.uid, account);
    state.records.set('users/mentor-uid', { role: 'mentor', mentorKey: 'mentor-key', email: recipient });
    const connect = () => {
      state.records.set(assignmentPath, {
        ...state.records.get(assignmentPath), portalMenteeUid: 'mentee', portalAssignmentAt: assignedAt
      });
    };
    if (!connectDuringPreparation) connect();
    await assert.rejects(deliverInvitation({
      ...state.options,
      generateLink: async () => {
        connect();
        return setupLink;
      }
    }), /Mentor already connected/);
    assert.equal(state.deliveries.length, 0);
  }
});

test('uncertain delivery is blocked from automatic retry', async () => {
  const state = fixture('uncertain');
  assert.equal(await deliverInvitation(state.options), 'uncertain');
  await assert.rejects(deliverInvitation(state.options), /awaiting reconciliation/);
  assert.equal(state.deliveries.length, 1);
});

test('delivery requires the approving user to remain an admin with Boolean permission', async () => {
  for (const user of [
    { role: 'admin' },
    { role: 'admin', canApproveInvitations: false },
    { role: 'admin', canApproveInvitations: 'true' },
    { role: 'mentee', canApproveInvitations: true }
  ]) {
    const state = fixture();
    state.records.set('users/operator', user);
    await assert.rejects(deliverInvitation(state.options), /operator is no longer authorized/);
    assert.equal(state.records.get(jobPath).state, 'approved');
    assert.equal(state.accounts.size, 1);
    assert.equal(state.deliveries.length, 0);
  }
});

test('conflicting accounts and reassignments do not dispatch', async () => {
  const state = fixture();
  state.accounts.set('mentor-uid', state.passwordAccount('mentor-uid', 'changed@example.test'));
  state.accounts.set('existing', state.passwordAccount('existing', recipient));
  state.records.set('users/existing', { role: 'mentee', email: recipient });
  await assert.rejects(deliverInvitation(state.options), /Incompatible or missing provisioned mentor Auth account/);
  assert.equal(state.records.get('users/existing').role, 'mentee');
  state.records.set(assignmentPath, { ...state.records.get(assignmentPath), assignedAt: Timestamp.fromMillis(2000) });
  await assert.rejects(deliverInvitation(state.options), /Assignment approval is missing or stale|Assignment or selection changed/);
  assert.equal(state.deliveries.length, 0);
});

test('dispatch does not provision an unverified mentor identity', async () => {
  const state = fixture();
  state.accounts.delete('mentor-uid');
  await assert.rejects(deliverInvitation(state.options), { code: 'auth/user-not-found' });
  assert.equal(state.accounts.size, 0);
  assert.equal(state.deliveries.length, 0);
});

test('revoking profile access while preparing an invitation prevents dispatch', async () => {
  const state = fixture();
  const prepare = async () => {
    state.records.set(assignmentPath, { ...state.records.get(assignmentPath), accessState: 'revoked' });
    return async () => assert.fail('Revoked assignment cannot send');
  };
  await assert.rejects(deliverInvitation({ ...state.options, prepare }), /Assignment or selection changed/);
  assert.equal(state.records.get(jobPath).state, 'failed');
  assert.equal(state.deliveries.length, 0);
});

test('dispatch rejects a mismatched selected match even with a valid canonical profile', async () => {
  const state = fixture();
  const path = 'matches/selected-match';
  state.records.set(path, { ...state.records.get(path), menteeUid: 'another-mentee' });
  await assert.rejects(deliverInvitation(state.options), /Selected match changed/);
  assert.equal(state.records.get(jobPath).state, 'approved');
  assert.equal(state.deliveries.length, 0);
});

test('a job that is no longer the assignment’s current invitation does not dispatch', async () => {
  const state = fixture();
  state.records.set(assignmentPath, { ...state.records.get(assignmentPath), invitationId: 'invitation0000000002' });
  await assert.rejects(deliverInvitation(state.options), /Assignment or selection changed/);
  assert.equal(state.records.get(jobPath).state, 'approved');
  assert.equal(state.accounts.size, 1);
  assert.equal(state.deliveries.length, 0);
});

test('only expired pre-dispatch claims can be recovered automatically', () => {
  assert.equal(isRetryable({ state: 'preparing', leaseUntil: Timestamp.fromMillis(1000) }, 2000), true);
  assert.equal(isRetryable({ state: 'preparing', leaseUntil: Timestamp.fromMillis(3000) }, 2000), false);
  assert.equal(isRetryable({ state: 'sending', leaseUntil: Timestamp.fromMillis(1000) }, 2000), false);
});

test('mentor invitation uses the branded template and the existing secure setup link', () => {
  const inputs = {
    mentorFirstName: 'Alex',
    menteeDisplayName: 'Jordan & Lee',
    setupLink,
    summaryEn: 'Private details',
    menteeEmail: 'private@example.test'
  };
  const message = mentorInvitation(inputs);
  assert.equal(message.subject, 'Welcome to the IH2H Mentor Program');
  assert.match(message.text, /Dear Alex,/);
  assert.match(message.text, /Your Mentee\nJordan & Lee/);
  assert.match(message.html, /Your Mentee/);
  assert.match(message.html, /Jordan &amp; Lee/);
  assert.match(message.html, /Set Your Password/);
  assert.match(message.html, /assets\/ih2h-logo.png/);
  assert.match(message.html, /password-setup#mode=resetPassword&amp;/);
  assert.doesNotMatch(message.text + message.html, /Private details|private@example.test/);
  assert.throws(() => mentorInvitation({ ...inputs, menteeDisplayName: '' }), /approved mentee display name/);
  assert.throws(() => mentorInvitation({ ...inputs, setupLink: 'https://example.test/password-setup#test' }), /Invalid mentor setup link/);
});

test('delivery accepts expanded approved fields but does not include them in the invitation', async () => {
  const state = fixture();
  const key = 'menteeProfiles/mentee';
  state.records.set(key, { ...state.records.get(key), goalsEn: 'Approved goals' });
  state.records.set('mentorSharedProfiles/mentor-key', {
    displayName: 'Unrelated projection', matchReasons: 'Approved reasons',
    email: 'shared@example.test', phone: '+12025550123'
  });
  assert.equal(await deliverInvitation(state.options), 'sent');
  const email = Buffer.from(state.deliveries[0], 'base64url').toString();
  const mimeBodies = [...email.matchAll(/Content-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+)\r\n--/g)]
    .map(part => Buffer.from(part[1], 'base64').toString()).join(' ');
  assert.match(mimeBodies, /Private Name/);
  assert.doesNotMatch(mimeBodies, /Approved goals|Approved reasons|shared@example.test|12025550123/);
});


test('delivery reuses a linked password identity and records the actual UID for migrated profiles', async () => {
  const state = fixture();
  const uid = 'mentor-uid';
  const account = { ...state.passwordAccount(uid, recipient),
    providerData: [{ providerId: 'password' }, { providerId: 'google.com' }] };
  state.accounts.set(uid, account);
  state.records.set(`users/${uid}`, { role: 'mentor', mentorKey: 'mentor-key', email: recipient });
  state.records.set(assignmentPath, { ...state.records.get(assignmentPath), mentorUid: uid, matchId: 'selected-match' });
  state.records.set('users/mentee', { role: 'mentee', selection: { mentorKey: 'mentor-key', matchId: 'selected-match' } });
  const profile = 'menteeProfiles/mentee';
  state.records.set(profile, { ...state.records.get(profile), uid: 'wrong-uid', goalsHe: 'מטרה' });
  await assert.rejects(deliverInvitation(state.options), /Canonical shareable mentee name is missing or invalid/);
  state.records.set(profile, { ...state.records.get(profile), uid: 'mentee' });
  assert.equal(await deliverInvitation(state.options), 'sent');
  assert.equal(state.records.get(jobPath).recipientUid, uid);
  assert.notEqual(state.records.get(jobPath).reservedUid, uid);
  assert.deepEqual([...state.accounts.values()], [account]);
});
