import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { initializeScriptFirebase, mentorIdentityCompatible, privatePath } from './firebase-script-utils.mjs';
import { createGmailTransport } from './email/gmail.mjs';
import { encodeMessage, mailbox } from './email/message.mjs';
import { createSetupLinkGenerator } from './email/password-setup-link.mjs';
import { canonicalInvitationName } from './approved-profile.mjs';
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

export function isRetryable(job, time = Date.now()) {
  return ['approved', 'failed'].includes(job.state)
    || (job.state === 'preparing' && job.leaseUntil instanceof Timestamp && job.leaseUntil.toMillis() < time);
}

async function assertLegacyDrained(db, tx) {
  // Include potentially in-flight sends even when the old assignment no longer points at them.
  const legacy = await tx.get(db.collection('mentorInvitations')
    .where('state', 'in', ['approved', 'preparing', 'sending', 'uncertain', 'failed']));
  for (const job of legacy.docs) {
    const state = job.get('state');
    if (state !== 'failed') throw new InvitationError('Drain or reconcile legacy invitations before canonical dispatch.');
    const assignment = await tx.get(db.collection('mentorAssignments').doc(job.get('mentorKey')));
    requireState(assignment.get('invitationId') !== job.id || !matchesAssignment(assignment.data(), job.data()),
      'Resolve the retryable legacy invitation before canonical dispatch.');
  }
}

async function sentAncestor(db, tx, id) {
  const canonical = (await tx.get(db.collection('invitations').doc(id))).data();
  if (canonical?.dispatchable === true) return canonical.kind === 'mentor' ? canonical : undefined;
  if (canonical && (canonical.kind !== 'mentor' || canonical.dispatchable !== false
    || canonical.sourcePath !== 'mentorInvitations/' + id)) return undefined;
  // The historical copy stores an opaque typed payload. Keep the original receipt
  // as the verifiable source for legacy resend ancestry during overlap.
  return (await tx.get(db.collection('mentorInvitations').doc(id))).data();
}

async function loadContext(db, tx, ref) {
  const job = (await tx.get(ref)).data();
  requireState(job?.kind === 'mentor' && job.dispatchable === true,
    'Only approved canonical mentor jobs can be dispatched. Historical copies are read-only.');
  requireState(!(await tx.get(db.collection('mentorInvitations').doc(ref.id))).exists,
    'This invitation ID exists in the legacy collection. Reconcile before dispatch.');
  await assertLegacyDrained(db, tx);
  const key = job.mentorKey;
  const assignment = db.collection('mentorAssignments').doc(key);
  const [a, mentee, profile, operator] = await tx.getAll(
    assignment, db.collection('users').doc(job.menteeUid), db.collection('menteeProfiles').doc(job.menteeUid),
    db.collection('users').doc(job.approvedBy)
  );
  requireState(operator.get('role') === 'admin' && operator.get('canApproveInvitations') === true,
    'Approving operator is no longer authorized.');
  const access = a.get('accessFor');
  requireState(access && matchesAssignment(access, job) && access.matchId === a.get('matchId')
    && access.mentorUid === a.get('mentorUid'), 'Assignment approval is missing or stale.');
  requireState(matchesAssignment(a.data(), job) && a.get('accessState') === 'approved' && a.get('invitationId') === ref.id
    && mentee.get('role') === 'mentee' && mentee.get('selection.mentorKey') === key
    && typeof mentee.get('selection.matchId') === 'string'
    && (a.get('matchId') ?? mentee.get('selection.matchId')) === mentee.get('selection.matchId'), 'Assignment or selection changed.');
  requireState(!(a.get('portalMenteeUid') === job.menteeUid && a.get('portalAssignmentAt') instanceof Timestamp
    && a.get('portalAssignmentAt').isEqual(job.assignedAt)), 'Mentor already connected.');
  if (job.resendOf) {
    const previous = await sentAncestor(db, tx, job.resendOf);
    requireState(matchesAssignment(previous, job) && previous.state === 'sent'
      && previous.mentorKey === key && mailbox(previous.recipient) === mailbox(job.recipient),
      'Resend must refer to a successful invitation for this assignment and recipient.');
  }
  const menteeDisplayName = canonicalInvitationName(profile.data(), job.menteeUid);
  requireState(menteeDisplayName, 'Canonical shareable mentee name is missing or invalid.');
  const mentorUid = a.get('mentorUid');
  const matchId = a.get('matchId');
  requireState(typeof mentorUid === 'string' && mentorUid && typeof matchId === 'string' && matchId,
    'Assignment needs a verified mentor UID and selected match before dispatch.');
  const [mentor, canonicalProfile, match] = await tx.getAll(db.doc(`users/${mentorUid}`),
    db.doc(`mentorProfiles/${mentorUid}`), db.doc(`matches/${matchId}`));
  requireState(mentor.get('role') === 'mentor' && mentor.get('mentorKey') === key
    && mentor.get('email') === job.recipient, 'Canonical mentor identity or recipient changed.');
  requireState(match.get('menteeUid') === job.menteeUid && match.get('mentorUid') === mentorUid
    && match.get('mentorKey') === key && match.get('decision') === 'selected', 'Selected match changed.');
  const mentorName = canonicalProfile.get('uid') === mentorUid ? canonicalProfile.get('displayName') : undefined;
  return {
    job, assignment, mentorUid,
    mentorFirstName: typeof mentorName === 'string' ? mentorName.trim().split(/\s+/, 1)[0] : undefined,
    menteeDisplayName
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

async function finish(db, ref, attempt, allowed, state, extra = {}, legacyReconciliation = false) {
  await db.runTransaction(async tx => {
    const job = (await tx.get(ref)).data();
    requireState(job && (legacyReconciliation || (job.kind === 'mentor' && job.dispatchable === true))
      && job.attempt === attempt && allowed.includes(job.state), 'Attempt changed. Inspect the invitation before retrying.');
    const assignment = db.collection('mentorAssignments').doc(job.mentorKey);
    const a = await tx.get(assignment);
    const current = a.get('invitationId') === ref.id && matchesAssignment(a.data(), job);
    transition(tx, ref, current ? assignment : null, state, extra, a.get('firstInvitedAt') ?? a.get('invitedAt'));
  });
}

export async function deliverInvitation({ db, auth, id, from, prepare, generateLink }) {
  const ref = db.collection('invitations').doc(id);
  const attempt = randomUUID();
  const { job, mentorUid: uid } = await db.runTransaction(async tx => {
    const { job, assignment, mentorUid } = await loadContext(db, tx, ref);
    requireState(isRetryable(job), 'Invitation already claimed, sent, or awaiting reconciliation.');
    transition(tx, ref, assignment, 'preparing', {
      attempt, leaseUntil: Timestamp.fromMillis(Date.now() + leaseMs), startedAt: now()
    });
    return { job, mentorUid };
  });

  const email = mailbox(job.recipient);
  let dispatching = false;
  try {
    requireState(mentorIdentityCompatible(await auth.getUser(uid), email),
      'Incompatible or missing provisioned mentor Auth account.');
    const send = await prepare();

    const setupLink = await generateLink({ email });
    const messageId = `mentor-${id}@mentor-mentee-mvp.web.app`;
    requireState(mentorIdentityCompatible(await auth.getUser(uid), email), 'Incompatible Auth account.');
    const raw = await db.runTransaction(async tx => {
      const context = await loadContext(db, tx, ref);
      requireState(context.job.attempt === attempt && context.job.state === 'preparing'
        && context.mentorUid === uid && context.job.recipient === job.recipient,
      'Preparation claim, assigned mentor or recipient changed.');
      const { assignment, mentorFirstName, menteeDisplayName } = context;
      const message = mentorInvitation({ mentorFirstName, menteeDisplayName, setupLink });
      const raw = encodeMessage({ ...message, from, to: email, messageId });
      transition(tx, ref, assignment, 'sending', { dispatchAt: now(), messageId, recipientUid: uid, sender: mailbox(from) });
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
    const canonicalRef = db.collection('invitations').doc(id);
    const legacyRef = db.collection('mentorInvitations').doc(id);
    if (values.reconcile) {
      const [canonical, legacy] = await db.getAll(canonicalRef, legacyRef);
      const canonicalJob = canonical.get('kind') === 'mentor' && canonical.get('dispatchable') === true;
      requireState(!canonicalJob || !legacy.exists, 'Invitation ID collision. Reconcile ownership before updating either record.');
      const ref = canonicalJob ? canonicalRef : legacyRef;
      const job = (canonicalJob ? canonical : legacy).data();
      requireState(job && ['uncertain','sending'].includes(job.state) && job.dispatchAt instanceof Timestamp
        && Date.now() - job.dispatchAt.toMillis() >= leaseMs, 'Only unresolved dispatches older than ten minutes can be reconciled.');
      await finish(db, ref, job.attempt, ['uncertain','sending'], values.reconcile === 'delivered' ? 'sent' : 'failed',
        { reconciledAt: now(), reconciliation: values.reconcile }, !canonicalJob);
      console.log('Reconciliation recorded.');
    } else if (values.send) {
      const from = mailbox(values.from);
      const transport = createGmailTransport({ directory: path.join(privatePath, 'gmail'), from, showConsentUrl: url => console.log(url) });
      const state = await deliverInvitation({ db, auth: getAuth(app), id, from, prepare: transport.prepare,
        generateLink: createSetupLinkGenerator({ auth: getAuth(app), db }) });
      console.log(`Delivery state: ${state}`);
      if (state !== 'sent') process.exitCode = 1;
    } else {
      const [canonical, legacy] = await db.getAll(canonicalRef, legacyRef);
      const canonicalJob = canonical.get('kind') === 'mentor' && canonical.get('dispatchable') === true;
      const snapshot = canonicalJob || !legacy.exists ? canonical : legacy;
      requireState(snapshot.exists, 'Unknown invitation ID.');
      console.log(JSON.stringify({ id, source: snapshot.ref.parent.id, dispatchable: canonicalJob && !legacy.exists, state: snapshot.get('state'), recipient: snapshot.get('recipient'),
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
