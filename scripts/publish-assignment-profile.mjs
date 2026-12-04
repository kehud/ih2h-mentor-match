import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { digest, initializeScriptFirebase } from './firebase-script-utils.mjs';
import { isApprovedProfile } from './approved-profile.mjs';

const keyPattern = /^[^/]+$/;
const normalize = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const text = value => typeof value === 'string' ? value.trim()
  : Array.isArray(value) && value.every(item => typeof item === 'string') ? value.map(item => item.trim()).filter(Boolean).join('\n') : '';

function requireState(condition, message) {
  if (!condition) throw new Error(message);
}

export async function publishAssignmentProfile({ db, auth, mentorKey, operatorUid, subject, fields, consentRef, confirmation }) {
  requireState(keyPattern.test(mentorKey ?? '') && keyPattern.test(operatorUid ?? '')
    && ['mentor', 'mentee'].includes(subject), 'Supply an assignment key, operator UID and profile subject.');
  const available = new Set(['email', 'phone', 'summaryEn', 'summaryHe',
    ...['professionalBackground', 'goals', 'interests', 'hobbies', 'matchReasons', 'sharedInterests']
      .flatMap(name => [name + 'En', name + 'He'])]);
  const requested = [...new Set(fields)].sort();
  requireState(requested.every(field => available.has(field)), 'An approved field name is unsupported.');
  requireState(!requested.length || (typeof consentRef === 'string' && consentRef.trim()),
    'Record a consent reference for the requested fields.');

  const assignmentRef = db.doc(`mentorAssignments/${mentorKey}`);
  const output = db.doc(`${subject === 'mentor' ? 'menteeSharedMentorProfiles' : 'mentorSharedProfiles'}/${mentorKey}`);
  return db.runTransaction(async tx => {
    const [assignmentDoc, operator, binding, directory] = await tx.getAll(assignmentRef, db.doc(`users/${operatorUid}`),
      db.doc(`mentorBindings/${mentorKey}`), db.doc(`adminMentors/${mentorKey}`));
    requireState(operator.get('role') === 'admin' && operator.get('canApproveInvitations') === true,
      'The operator lacks approval permission.');
    const assignment = assignmentDoc.data();
    const mentorUid = binding.get('uid');
    requireState(assignment?.assignedAt instanceof Timestamp && typeof assignment.menteeUid === 'string'
      && keyPattern.test(assignment.menteeUid) && typeof mentorUid === 'string' && keyPattern.test(mentorUid)
      && (assignment.mentorUid === undefined || assignment.mentorUid === mentorUid)
      && (subject !== 'mentor' || assignment.mentorUid === mentorUid),
    'The assignment or current mentor binding is missing or inconsistent.');
    const uid = subject === 'mentor' ? mentorUid : assignment.menteeUid;
    const [legacy, mentorRole, profile, intake] = await tx.getAll(
      db.doc(`mentees/${assignment.menteeUid}`), db.doc(`users/${mentorUid}`),
      db.doc(`${subject}Profiles/${uid}`), db.doc(`privateIntake/${uid}`));
    const matchId = assignment.matchId ?? legacy.get('selectedMatchId');
    requireState(typeof matchId === 'string' && keyPattern.test(matchId)
      && legacy.get('selectedMentorKey') === mentorKey && legacy.get('selectedMatchId') === matchId
      && mentorRole.get('role') === 'mentor' && mentorRole.get('mentorKey') === mentorKey,
    'The current selection or mentor role does not reconcile.');
    const [match, reasons, user, existing] = await tx.getAll(db.doc(`matches/${matchId}`),
      db.doc(`privateIntake/${mentorUid}/matchReasons/${matchId}`), db.doc(`users/${uid}`), output);
    requireState(match.get('menteeId') === assignment.menteeUid && match.get('mentorKey') === mentorKey
      && match.get('decision') === 'selected' && (match.get('mentorUid') ?? mentorUid) === mentorUid
      && (match.get('menteeUid') ?? assignment.menteeUid) === assignment.menteeUid
      && user.get('role') === subject, 'The selected match or profile role does not reconcile.');

    const canonical = profile.get('uid') === uid;
    const [name, legacyName] = [canonical ? text(profile.get('displayName'))
      || [text(profile.get('firstName')), text(profile.get('lastName'))].filter(Boolean).join(' ') : '',
    subject === 'mentor' ? text(directory.get('mentorFullName'))
      : [text(legacy.get('firstName')), text(legacy.get('lastName'))].filter(Boolean).join(' ')];
    const displayName = name || legacyName;
    requireState(displayName && !displayName.includes('@'), 'A shareable account name is unavailable.');
    const projection = { displayName, menteeUid: assignment.menteeUid, assignedAt: assignment.assignedAt,
      ...(assignment.mentorUid ? { mentorUid } : {}) };
    const source = intake.get('uid') === uid && intake.get('role') === subject ? intake.get('v2.fields') : undefined;
    const reasonOwner = reasons.get('mentorUid') === mentorUid
      && reasons.get('menteeUid') === assignment.menteeUid && reasons.get('matchId') === matchId;
    for (const field of requested) {
      const suffix = field.slice(-2);
      const language = suffix.toLowerCase();
      let value;
      if (field === 'email') {
        const account = await auth.getUser(uid);
        const email = normalize(account.email);
        const legacyEmail = subject === 'mentor' ? directory.get('mentorEmail') : legacy.get('email');
        requireState(!account.disabled && email && email === normalize(user.get('email'))
          && (!legacyEmail || email === normalize(legacyEmail)), 'The approved email must match the canonical Auth address.');
        value = email;
      } else if (field === 'phone') value = text(source?.[subject + 'Phone']);
      else if (field.startsWith('matchReasons')) value = text(subject === 'mentor'
        ? match.get(`reasons.${language}`) : reasonOwner ? reasons.get(`reasons.${language}`) : undefined);
      else if (field.startsWith('sharedInterests')) value = text(match.get(`matchedAreas.${language}`));
      else {
        const base = field.slice(0, -2);
        const name = base === 'summary' ? 'Bio' : base[0].toUpperCase() + base.slice(1);
        value = text(source?.[subject + name + suffix]);
      }
      if (value) projection[field] = value;
    }
    requireState(isApprovedProfile(projection, assignment), 'An approved field has an invalid format or length.');
    const preview = { mentorKey, matchId, subject, operatorUid, consentRef: consentRef?.trim() ?? '',
      fields: requested, projection, previousVersion: existing.updateTime ?? null };
    const hash = digest(JSON.stringify(preview));
    if (confirmation === undefined) return { hash, preview };
    requireState(confirmation === hash, 'Approval hash differs. Review a fresh preview for the current assignment.');
    tx.set(output, { ...projection, approvedAt: FieldValue.serverTimestamp() });
    return { hash, published: true, path: output.path };
  }, confirmation === undefined ? { readOnly: true } : undefined);
}

async function main() {
  const { values } = parseArgs({ options: {
    live: { type: 'boolean' }, emulator: { type: 'boolean' }, 'mentor-key': { type: 'string' },
    operator: { type: 'string' }, subject: { type: 'string' }, fields: { type: 'string' },
    'consent-ref': { type: 'string' }, confirm: { type: 'string' }
  } });
  requireState(Boolean(values.live) !== Boolean(values.emulator), 'Choose --live or --emulator.');
  const { app } = initializeScriptFirebase({ live: values.live, requireFirestore: true, demoProject: 'demo-mentor-import' });
  try {
    const result = await publishAssignmentProfile({
      db: getFirestore(app), auth: getAuth(app), mentorKey: values['mentor-key'], operatorUid: values.operator,
      subject: values.subject, fields: values.fields?.split(',').map(field => field.trim()).filter(Boolean) ?? [],
      consentRef: values['consent-ref'], confirmation: values.confirm
    });
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await deleteApp(app);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error('Profile publication stopped:', error.code ?? error.message);
    process.exitCode = 1;
  });
}
