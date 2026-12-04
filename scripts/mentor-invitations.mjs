import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { findUser, generatePassword, initializeScriptFirebase, privatePath } from './firebase-script-utils.mjs';
import { createGmailTransport } from './email/gmail.mjs';
import { encodeMessage, mailbox } from './email/message.mjs';
import { createSetupLinkGenerator } from './email/password-setup-link.mjs';
import { mentorInvitation } from './email/mentor-invitation.mjs';

const leaseMs = 10 * 60 * 1000;
const now = () => FieldValue.serverTimestamp();

class InvitationError extends Error {}

function requireState(condition, message) {
  if (!condition) throw new InvitationError(message);
}

function matchesAssignment(a, job) {
  return a?.menteeUid === job.menteeUid && a.assignedAt instanceof Timestamp && a.assignedAt.isEqual(job.assignedAt);
}

const sharedTextFields = [
  'summaryEn', 'summaryHe', 'personalBackground', 'professionalBackground',
  'goals', 'interests', 'hobbies', 'matchReasons', 'sharedInterests'
];
const sharedProfileKeys = new Set([
  'menteeUid', 'assignedAt', 'approvedAt', 'displayName', 'email', 'phone', ...sharedTextFields
]);

function isApprovedProfile(profile, job) {
  return matchesAssignment(profile, job)
    && Object.keys(profile).every(key => sharedProfileKeys.has(key))
    && typeof profile.displayName === 'string' && profile.displayName.trim() && profile.displayName.length <= 200
    && (!('approvedAt' in profile) || profile.approvedAt instanceof Timestamp)
    && sharedTextFields.every(key => !(key in profile) || (typeof profile[key] === 'string' && profile[key].length <= 2000))
    && (!('email' in profile) || (typeof profile.email === 'string' && profile.email.length <= 254
        && /^[a-zA-Z0-9._+%-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(profile.email)))
    && (!('phone' in profile) || (typeof profile.phone === 'string' && /^\+[1-9][0-9]{7,14}$/.test(profile.phone)));
}

export function isRetryable(job, time = Date.now()) {
  return ['approved', 'failed'].includes(job.state)
    || (job.state === 'preparing' && job.leaseUntil instanceof Timestamp && job.leaseUntil.toMillis() < time);
}

async function loadContext(db, tx, ref) {
  const job = (await tx.get(ref)).data();
  requireState(job, 'Unknown invitation ID.');
  const key = job.mentorKey;
  const assignment = db.collection('mentorAssignments').doc(key);
  const [a, mentee, profile, mentor, operator] = await tx.getAll(
    assignment, db.collection('mentees').doc(job.menteeUid), db.collection('mentorSharedProfiles').doc(key),
    db.collection('adminMentors').doc(key), db.collection('users').doc(job.approvedBy)
  );
  requireState(operator.get('role') === 'admin' && operator.get('canApproveInvitations') === true,
    'Approving operator is no longer authorized.');
  requireState(matchesAssignment(a.data(), job) && a.get('invitationId') === ref.id
    && mentee.get('selectedMentorKey') === key, 'Assignment or selection changed.');
  requireState(!(a.get('portalMenteeUid') === job.menteeUid && a.get('portalAssignmentAt') instanceof Timestamp
    && a.get('portalAssignmentAt').isEqual(job.assignedAt)), 'Mentor already connected.');
  if (job.resendOf) {
    const previous = (await tx.get(db.collection('mentorInvitations').doc(job.resendOf))).data();
    requireState(matchesAssignment(previous, job) && previous.state === 'sent'
      && previous.mentorKey === key && mailbox(previous.recipient) === mailbox(job.recipient),
      'Resend must refer to a successful invitation for this assignment and recipient.');
  }
  const shared = profile.data();
  requireState(isApprovedProfile(shared, job), 'Approved shared profile is missing or stale.');
  requireState(mailbox(mentor.get('mentorEmail')) === mailbox(job.recipient), 'Mentor address changed.');
  const mentorName = mentor.get('mentorFullName');
  return {
    job, assignment,
    mentorFirstName: typeof mentorName === 'string' ? mentorName.trim().split(/\s+/, 1)[0] : undefined,
    menteeDisplayName: shared.displayName
  };
}

function transition(tx, ref, assignment, state, extra = {}, originalSentAt) {
  const dates = state === 'sent' ? { invitedAt: now() } : {};
  tx.update(ref, { state, updatedAt: now(), ...dates, ...extra });
  if (assignment) tx.update(assignment, {
    invitationState: state, invitationUpdatedAt: now(), ...dates,
    ...(state === 'sent' ? { firstInvitedAt: originalSentAt ?? dates.invitedAt } : {})
  });
}

async function finish(db, ref, attempt, allowed, state, extra = {}) {
  await db.runTransaction(async tx => {
    const job = (await tx.get(ref)).data();
    requireState(job?.attempt === attempt && allowed.includes(job.state), 'Attempt changed. Inspect the invitation before retrying.');
    const assignment = db.collection('mentorAssignments').doc(job.mentorKey);
    const a = await tx.get(assignment);
    const current = a.get('invitationId') === ref.id && matchesAssignment(a.data(), job);
    transition(tx, ref, current ? assignment : null, state, extra, a.get('firstInvitedAt') ?? a.get('invitedAt'));
  });
}

async function verifyRole(db, tx, uid, job, reservedUid) {
  const user = db.collection('users').doc(uid);
  const binding = db.collection('mentorBindings').doc(job.mentorKey);
  const [role, bound, mentee] = await tx.getAll(user, binding, db.collection('mentees').doc(uid));
  const fresh = !role.exists && !bound.exists && uid === reservedUid;
  const compatible = role.get('role') === 'mentor' && role.get('mentorKey') === job.mentorKey
    && bound.get('uid') === uid && mailbox(role.get('email')) === mailbox(job.recipient);
  requireState(!mentee.exists && (fresh || compatible), 'Conflicting account or mentor binding. No existing role will be replaced.');
  return { user, binding, fresh };
}

function verifyIdentity(account, email) {
  requireState(account.email && mailbox(account.email) === email && !account.disabled
    && !Object.keys(account.customClaims ?? {}).length && account.providerData.length === 1
    && account.providerData[0].providerId === 'password', 'Incompatible Auth account.');
}

export async function deliverInvitation({ db, auth, id, from, prepare, generateLink }) {
  const ref = db.collection('mentorInvitations').doc(id);
  const attempt = randomUUID();
  const { job, reservedUid } = await db.runTransaction(async tx => {
    const { job, assignment } = await loadContext(db, tx, ref);
    requireState(isRetryable(job), 'Invitation already claimed, sent, or awaiting reconciliation.');
    const reservedUid = job.reservedUid ?? randomUUID();
    transition(tx, ref, assignment, 'preparing', {
      attempt, reservedUid, leaseUntil: Timestamp.fromMillis(Date.now() + leaseMs), startedAt: now()
    });
    return { job, reservedUid };
  });

  const email = mailbox(job.recipient);
  let dispatching = false;
  try {
    const send = await prepare();
    const existing = await findUser(auth, email);
    requireState(!job.resendOf || existing, 'Cannot resend to a missing mentor Auth account.');
    const uid = existing?.uid ?? reservedUid;
    if (existing) verifyIdentity(existing, email);
    const currentContext = async tx => {
      const context = await loadContext(db, tx, ref);
      requireState(context.job.attempt === attempt && context.job.state === 'preparing', 'Preparation claim changed.');
      return context;
    };
    await db.runTransaction(async tx => {
      await currentContext(tx);
      const role = await verifyRole(db, tx, uid, job, reservedUid);
      // Never recreate an independently provisioned account with a missing Auth identity.
      requireState(existing || role.fresh, 'Missing Auth identity for existing mentor binding.');
      requireState(!job.resendOf || !role.fresh, 'Cannot resend without the existing mentor binding.');
    });
    if (!existing) await auth.createUser({ uid, email, password: generatePassword() });
    verifyIdentity(await auth.getUser(uid), email);
    await db.runTransaction(async tx => {
      await currentContext(tx);
      const { fresh, user, binding } = await verifyRole(db, tx, uid, job, reservedUid);
      if (fresh) {
        tx.create(user, { role: 'mentor', mentorKey: job.mentorKey, email });
        tx.create(binding, { uid });
      }
    });

    const setupLink = await generateLink({ email });
    const messageId = `mentor-${id}@mentor-mentee-mvp.web.app`;
    verifyIdentity(await auth.getUser(uid), email);
    const raw = await db.runTransaction(async tx => {
      const { assignment, mentorFirstName, menteeDisplayName } = await currentContext(tx);
      const { fresh } = await verifyRole(db, tx, uid, job, reservedUid);
      requireState(!fresh, 'Mentor binding removed.');
      const message = mentorInvitation({ mentorFirstName, menteeDisplayName, setupLink });
      const raw = encodeMessage({ ...message, from, to: email, messageId });
      transition(tx, ref, assignment, 'sending', { dispatchAt: now(), messageId, sender: mailbox(from) });
      return raw;
    });
    dispatching = true;
    const result = await send(raw);
    const state = result.status === 'successful' ? 'sent' : result.status === 'failed' ? 'failed' : 'uncertain';
    await finish(db, ref, attempt, ['sending'], state,
      result.httpStatus ? { gmailHttpStatus: result.httpStatus } : {});
    return state;
  } catch (error) {
    // A crash after the dispatch checkpoint leaves sending blocked for manual review.
    try {
      await finish(db, ref, attempt, [dispatching ? 'sending' : 'preparing'], dispatching ? 'uncertain' : 'failed');
    } catch {
      throw new InvitationError('Could not record the result. Inspect the invitation before retrying.');
    }
    throw error;
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    invitation: { type: 'string' }, live: { type: 'boolean' }, send: { type: 'boolean' },
    from: { type: 'string' }, reconcile: { type: 'string' }
  } });
  const id = values.invitation;
  requireState(/^[a-zA-Z0-9]{20}$/.test(id ?? ''), 'Provide --invitation with the ID shown in Relationships.');
  requireState(!values.send || (values.live && values.from && !values.reconcile), 'Sending requires --live --send --from ADDRESS.');
  requireState(!values.reconcile || (values.live && ['delivered','not-delivered'].includes(values.reconcile)), 'Invalid reconciliation option.');
  const { app } = initializeScriptFirebase({ live: values.live, requireFirestore: true, demoProject: 'demo-mentor-portal' });
  try {
    const db = getFirestore(app);
    const ref = db.collection('mentorInvitations').doc(id);
    if (values.reconcile) {
      const job = (await ref.get()).data();
      requireState(job && ['uncertain','sending'].includes(job.state) && job.dispatchAt instanceof Timestamp
        && Date.now() - job.dispatchAt.toMillis() >= leaseMs, 'Only unresolved dispatches older than ten minutes can be reconciled.');
      await finish(db, ref, job.attempt, ['uncertain','sending'], values.reconcile === 'delivered' ? 'sent' : 'failed',
        { reconciledAt: now(), reconciliation: values.reconcile });
      console.log('Reconciliation recorded.');
    } else if (values.send) {
      const from = mailbox(values.from);
      const transport = createGmailTransport({ directory: path.join(privatePath, 'gmail'), from, showConsentUrl: url => console.log(url) });
      const state = await deliverInvitation({ db, auth: getAuth(app), id, from, prepare: transport.prepare,
        generateLink: createSetupLinkGenerator({ auth: getAuth(app), db }) });
      console.log(`Delivery state: ${state}`);
      if (state !== 'sent') process.exitCode = 1;
    } else {
      const snapshot = await ref.get();
      requireState(snapshot.exists, 'Unknown invitation ID.');
      console.log(JSON.stringify({ id, state: snapshot.get('state'), recipient: snapshot.get('recipient'),
        messageId: snapshot.get('messageId') ?? null, sender: snapshot.get('sender') ?? null,
        sentAt: snapshot.get('invitedAt')?.toDate().toISOString() ?? null }));
    }
  } finally { await deleteApp(app); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    // Provider exceptions can contain request payloads; print only our own operational diagnostics.
    console.error(error instanceof InvitationError ? error.message : 'Operation failed. Inspect the invitation state before retrying.');
    process.exitCode = 1;
  });
}
