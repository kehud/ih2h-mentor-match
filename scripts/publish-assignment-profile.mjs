import { isDeepStrictEqual, parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { digest, initializeScriptFirebase, mentorIdentityCompatible } from './firebase-script-utils.mjs';
import { loadV2Workbook } from './migration-workbook-v2.mjs';
import { isApprovedProfile } from './approved-profile.mjs';

const keyPattern = /^[^/]+$/;
const normalize = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const text = value => typeof value === 'string' ? value.trim()
  : Array.isArray(value) && value.every(item => typeof item === 'string') ? value.map(item => item.trim()).filter(Boolean).join('\n') : '';

function requireState(condition, message) {
  if (!condition) throw new Error(message);
}

const workbookProfileFields = {
  summary: 'Bio', professionalBackground: 'ProfessionalBackground', goals: 'Goals',
  interests: 'Interests', hobbies: 'Hobbies'
};

function workbookField(role, field) {
  if (field === 'cohort') return role === 'mentee' ? 'cohort' : undefined;
  if (field === 'languages') return role + 'Languages';
  const parts = /^(.*)(En|He)$/.exec(field);
  if (!parts || !Object.hasOwn(workbookProfileFields, parts[1])) return undefined;
  if (parts[1] === 'goals' && role !== 'mentee') return undefined;
  return role + workbookProfileFields[parts[1]] + parts[2];
}

function isEmptyProfileField(value) {
  return value == null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length);
}

const workbookAudience = { mentor: 'recommendations-and-assignment', mentee: 'assigned-mentor' };
const shareableFields = new Set(['uid', 'displayName', 'firstName', 'lastName', 'cohort', 'languages',
  ...['summary', 'personalBackground', 'professionalBackground', 'goals', 'interests', 'hobbies']
    .flatMap(name => [name + 'En', name + 'He'])]);

function eligibleAccount(account, subject, email) {
  return account && email && normalize(account.email) === email && !account.disabled
    && account.customClaims?.admin !== true && (!account.customClaims?.role || account.customClaims.role === subject)
    && (subject !== 'mentor' || mentorIdentityCompatible(account, email));
}

function approvedWorkbookFields(subject) {
  return ['cohort', 'languages', ...Object.keys(workbookProfileFields).flatMap(name => [name + 'En', name + 'He'])]
    .filter(field => workbookField(subject, field));
}

async function inspectCanonicalProfile(db, tx, { uid, subject, row, fields }, workbookHash) {
  const profileRef = db.doc(`${subject}Profiles/${uid}`);
  const [user, profile, intake] = await tx.getAll(db.doc(`users/${uid}`), profileRef, db.doc(`privateIntake/${uid}`));
  const result = { path: profileRef.path, uid, subject, audience: workbookAudience[subject],
    workbookRow: row.row, fields, profileVersion: profile.updateTime, intakeVersion: intake.updateTime,
    roleVersion: user.updateTime, additions: {}, unchanged: [], holds: [], notices: [] };
  const hold = reason => { result.holds.push({ reason }); return result; };
  if (user.get('role') !== subject || normalize(user.get('email')) !== row[subject + 'Email']
    || profile.get('uid') !== uid || intake.get('uid') !== uid || intake.get('role') !== subject) {
    return hold('The role, profile or intake does not match the Auth account.');
  }
  if (!Object.keys(profile.data()).every(field => shareableFields.has(field))) {
    return hold('Canonical profile contains fields outside the shareable contract.');
  }
  if (intake.get('v2.workbookHash') !== workbookHash || intake.get('v2.row') !== row.row) {
    return hold('Private intake does not verify the exact workbook and row.');
  }
  if (subject === 'mentor') {
    const mentorKey = user.get('mentorKey');
    if (!keyPattern.test(mentorKey ?? '')) return hold('Mentor key is missing.');
    const owners = await tx.get(db.collection('users').where('mentorKey', '==', mentorKey));
    if (owners.docs.filter(doc => doc.get('role') === 'mentor').some(doc => doc.id !== uid)) {
      return hold('The canonical mentor key conflicts.');
    }
  }
  const name = text(profile.get('displayName'))
    || [profile.get('firstName'), profile.get('lastName')].map(text).filter(Boolean).join(' ');
  if (row[subject + 'Name'] && row[subject + 'Name'] !== name) {
    result.notices.push('Workbook name differs. The existing canonical name is preserved.');
  }
  for (const field of fields) {
    const source = workbookField(subject, field);
    const raw = row[source];
    const stored = field === 'cohort' ? intake.get('cohort') : intake.get('v2.fields')?.[source];
    if (isEmptyProfileField(raw)) {
      result.notices.push(`Workbook has no value for ${field}.`);
      continue;
    }
    if (!isDeepStrictEqual(raw, stored)) {
      result.holds.push({ field, reason: 'Workbook value differs from verified intake.' });
      continue;
    }
    const value = field === 'languages' ? raw : text(raw);
    const strings = Array.isArray(value) ? value : [value];
    if (!strings.every(item => typeof item === 'string' && item.trim() && item.length <= 2000
      && !/[\w.+%-]+@[\w.-]+\.[A-Za-z]{2,}|(?:\+?\d[ .()-]?){9,}/.test(item))) {
      result.holds.push({ field, reason: 'Value exceeds profile limits or appears to contain contact information.' });
      continue;
    }
    const current = profile.get(field);
    if (isDeepStrictEqual(current, value)) result.unchanged.push(field);
    else if (isEmptyProfileField(current)) result.additions[field] = value;
    else result.holds.push({ field, reason: 'Existing canonical value differs. Preserve it.' });
  }
  return result;
}

export async function enrichCanonicalProfile({
  db, auth, target, uid, operatorUid, subject, fields, workbook, bulk = false, confirmation
}) {
  requireState(keyPattern.test(operatorUid ?? '') && typeof target === 'string'
    && (bulk || (keyPattern.test(uid ?? '') && Object.hasOwn(workbookAudience, subject))),
  'Supply a target and operator, and either bulk mode or a profile UID and role.');
  requireState(workbook && !workbook.errors.length, 'The V2 workbook failed validation.');
  const operatorAccount = await auth.getUser(operatorUid);
  requireState(!operatorAccount.disabled, 'The operator Auth account is disabled.');

  const subjectEmail = bulk ? undefined : normalize((await auth.getUser(uid)).email);
  const input = bulk ? [
    ...workbook.rows.Mentees.map(row => ({ subject: 'mentee', row })),
    ...workbook.rows.Mentors.map(row => ({ subject: 'mentor', row }))
  ] : [{ subject, row: workbook.rows[subject === 'mentor' ? 'Mentors' : 'Mentees']
    .find(item => item[subject + 'Email'] === subjectEmail) }];
  const candidates = await Promise.all(input.map(async ({ subject, row }) => {
    const requested = bulk ? approvedWorkbookFields(subject) : [...new Set(fields)].sort();
    requireState(requested.length && requested.every(field => workbookField(subject, field)),
      'Choose supported workbook fields. Names, contact details and pair content are excluded.');
    if (!row) return { subject, fields: requested, error: 'No workbook row matches the Auth account.' };
    const email = row[subject + 'Email'];
    try {
      const account = await auth.getUserByEmail(email);
      if (eligibleAccount(account, subject, email) && (bulk || account.uid === uid)) {
        return { uid: account.uid, subject, row, fields: requested };
      }
    } catch (error) {
      if (error.code !== 'auth/user-not-found') throw error;
    }
    return { subject, row, fields: requested, error: 'No eligible Auth identity matches this workbook row.' };
  }));
  const active = candidates.filter(candidate => !candidate.error);
  requireState(new Set(active.map(candidate => candidate.uid)).size === active.length,
    'The workbook resolves more than one participant to the same Auth UID.');

  return db.runTransaction(async tx => {
    const operator = await tx.get(db.doc(`users/${operatorUid}`));
    requireState(operator.get('role') === 'admin' && operator.get('canApproveInvitations') === true,
      'The operator lacks approval permission.');
    const profiles = await Promise.all(candidates.map(candidate => candidate.error
      ? { subject: candidate.subject, workbookRow: candidate.row?.row, holds: [{ reason: candidate.error }] }
      : inspectCanonicalProfile(db, tx, candidate, workbook.workbookHash)));
    const preview = { target, operatorUid, operatorVersion: operator.updateTime, workbookHash: workbook.workbookHash,
      policy: 'approved-v2-profile-visibility', profiles };
    const hash = digest(JSON.stringify(preview));
    const held = profiles.filter(profile => profile.holds.length).length;
    if (confirmation === undefined) return { hash, held, preview };
    requireState(hash === confirmation && !held, 'Confirmation differs or the preview contains holds.');
    requireState(profiles.length <= 450, 'The workbook exceeds the atomic publication limit.');
    const currentOperator = await auth.getUser(operatorUid);
    requireState(!currentOperator.disabled, 'The operator Auth account is disabled.');
    for (const { uid, subject, row } of active) {
      const email = row[subject + 'Email'];
      const current = await auth.getUserByEmail(email);
      requireState(current.uid === uid && eligibleAccount(current, subject, email),
        'Auth status changed. Review a fresh preview.');
    }
    const changed = profiles.filter(profile => Object.keys(profile.additions).length);
    for (const profile of changed) tx.update(db.doc(profile.path), profile.additions);
    return { hash, profilesReviewed: profiles.length, profilesEnriched: changed.length };
  }, confirmation === undefined ? { readOnly: true } : undefined);
}

export async function publishAssignmentProfile({ db, auth, mentorKey, operatorUid, subject, fields, consentRef, confirmation, workbook, target }) {
  requireState(keyPattern.test(mentorKey ?? '') && keyPattern.test(operatorUid ?? '')
    && ['mentor', 'mentee'].includes(subject), 'Supply an assignment key, operator UID and profile subject.');
  const available = new Set(['email', 'phone', 'summaryEn', 'summaryHe',
    ...['professionalBackground', 'goals', 'interests', 'hobbies', 'matchReasons', 'sharedInterests']
      .flatMap(name => [name + 'En', name + 'He'])]);
  const requested = [...new Set(fields)].sort();
  requireState(requested.every(field => available.has(field)), 'An approved field name is unsupported.');
  const restricted = ['email', 'phone', 'matchReasonsEn', 'matchReasonsHe'];
  const workbookContact = workbook !== undefined;
  if (workbookContact) {
    requireState(!workbook.errors.length && requested.length && requested.every(field => ['email', 'phone'].includes(field)),
      'Workbook assignment publication requires a valid workbook and email or phone fields.');
  } else {
    requireState(!requested.length || (typeof consentRef === 'string' && consentRef.trim()),
      'Record a consent reference for legacy or pair-specific publication.');
  }

  const assignmentRef = db.doc(`mentorAssignments/${mentorKey}`);
  const output = db.doc(`${subject === 'mentor' ? 'menteeSharedMentorProfiles' : 'mentorSharedProfiles'}/${mentorKey}`);
  return db.runTransaction(async tx => {
    const [assignmentDoc, operator] = await tx.getAll(assignmentRef, db.doc(`users/${operatorUid}`));
    requireState(operator.get('role') === 'admin' && operator.get('canApproveInvitations') === true,
      'The operator lacks approval permission.');
    const assignment = assignmentDoc.data();
    const mentorUid = assignment?.mentorUid;
    requireState(assignment?.assignedAt instanceof Timestamp && typeof assignment.menteeUid === 'string'
      && keyPattern.test(assignment.menteeUid) && typeof mentorUid === 'string' && keyPattern.test(mentorUid),
    'The assignment or current mentor binding is missing or inconsistent.');
    const uid = subject === 'mentor' ? mentorUid : assignment.menteeUid;
    const [menteeRole, mentorRole, profile, intake] = await tx.getAll(
      db.doc(`users/${assignment.menteeUid}`), db.doc(`users/${mentorUid}`),
      db.doc(`${subject}Profiles/${uid}`), db.doc(`privateIntake/${uid}`));
    const matchId = assignment.matchId ?? menteeRole.get('selection.matchId');
    requireState(typeof matchId === 'string' && keyPattern.test(matchId)
      && menteeRole.get('selection.mentorKey') === mentorKey && menteeRole.get('selection.matchId') === matchId
      && menteeRole.get('role') === 'mentee' && mentorRole.get('role') === 'mentor' && mentorRole.get('mentorKey') === mentorKey,
    'The current selection or mentor role does not reconcile.');
    const recipientUid = subject === 'mentor' ? assignment.menteeUid : mentorUid;
    const disclosureRef = assignment.mentorUid === mentorUid && assignment.matchId === matchId
      ? assignmentRef.collection('disclosures').doc(recipientUid) : null;
    const [match, reasons, user, existing, priorDisclosure] = await tx.getAll(db.doc(`matches/${matchId}`),
      db.doc(`privateIntake/${mentorUid}/matchReasons/${matchId}`), db.doc(`users/${uid}`), output,
      ...(disclosureRef ? [disclosureRef] : []));
    requireState(match.get('menteeUid') === assignment.menteeUid && match.get('mentorKey') === mentorKey
      && match.get('decision') === 'selected' && match.get('mentorUid') === mentorUid
      && user.get('role') === subject, 'The selected match or profile role does not reconcile.');

    if (workbookContact) {
      const [account, recipientRole] = await Promise.all([
        auth.getUser(uid), tx.get(db.doc(`users/${recipientUid}`))
      ]);
      requireState(recipientRole.get('role') === (subject === 'mentor' ? 'mentee' : 'mentor'),
        'The assignment recipient role does not reconcile.');
      const email = normalize(account.email);
      const row = workbook.rows[subject === 'mentor' ? 'Mentors' : 'Mentees']
        .find(item => item[subject + 'Email'] === email);
      requireState(disclosureRef && eligibleAccount(account, subject, email) && row
        && normalize(user.get('email')) === email && profile.get('uid') === uid
        && intake.get('uid') === uid && intake.get('role') === subject
        && intake.get('v2.workbookHash') === workbook.workbookHash && intake.get('v2.row') === row.row,
      'The contact source or exact assignment does not reconcile with the workbook and Auth.');
      const current = priorDisclosure?.data();
      const sameDisclosure = current?.matchId === matchId
        && current.assignedAt instanceof Timestamp && current.assignedAt.isEqual(assignment.assignedAt);
      if (sameDisclosure) {
        requireState(current.approvedAt instanceof Timestamp
          && Object.keys(current).every(field => ['assignedAt', 'matchId', 'approvedAt', ...restricted].includes(field)),
        'Existing disclosure has an unsupported shape. Reconcile it before publication.');
      }
      const legacyProfile = existing.data();
      const approvedLegacy = isApprovedProfile(legacyProfile, assignment)
        && legacyProfile.approvedAt instanceof Timestamp ? legacyProfile : {};
      const details = {};
      // A new disclosure shadows the legacy contact and reason fallback. Carry
      // forward only the already approved, current recipient's restricted data.
      for (const key of restricted) {
        const value = sameDisclosure ? current[key] : approvedLegacy[key]
          ?? (key.startsWith('matchReasons') ? approvedLegacy.matchReasons : undefined);
        if (value !== undefined) details[key] = value;
      }
      for (const field of requested) {
        const raw = row[subject + 'Phone'];
        if (field === 'phone') {
          requireState(raw && isDeepStrictEqual(raw, intake.get('v2.fields')?.[subject + 'Phone']),
            'Workbook phone is missing or differs from verified intake.');
        }
        const compact = field === 'phone' ? raw.trim().replace(/[ ().-]/g, '') : '';
        const value = field === 'email' ? email : /^05\d{8}$/.test(compact)
          ? '+972' + compact.slice(1) : compact.replace(/^00/, '+');
        requireState(field === 'email' ? value.length <= 254 && /^[a-zA-Z0-9._+%-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(value)
          : /^\+[1-9][0-9]{7,14}$/.test(value), 'The verified contact value has an unsupported format.');
        requireState(details[field] === undefined || details[field] === value,
          'Existing approved contact differs. Preserve it and reconcile before publication.');
        details[field] = value;
      }
      const preview = { target, audience: 'current-assignment-recipient', path: disclosureRef.path,
        operatorUid, subject, uid, recipientUid, mentorKey, matchId, assignedAt: assignment.assignedAt,
        workbookHash: workbook.workbookHash, workbookRow: row.row, fields: requested, details,
        intakeVersion: intake.updateTime, roleVersion: user.updateTime, assignmentVersion: assignmentDoc.updateTime,
        recipientRoleVersion: recipientRole.updateTime,
        legacyVersion: existing.updateTime, disclosureVersion: priorDisclosure?.updateTime };
      const hash = digest(JSON.stringify(preview));
      if (confirmation === undefined) return { hash, preview };
      requireState(confirmation === hash, 'Confirmation differs. Review a fresh contact preview.');
      if (!sameDisclosure || Object.entries(details).some(([field, value]) => current[field] !== value)) {
        tx.set(disclosureRef, { assignedAt: assignment.assignedAt, matchId, approvedAt: FieldValue.serverTimestamp(), ...details });
      }
      return { hash, path: disclosureRef.path };
    }

    const canonical = profile.get('uid') === uid;
    const name = canonical ? text(profile.get('displayName'))
      || [text(profile.get('firstName')), text(profile.get('lastName'))].filter(Boolean).join(' ') : '';
    const displayName = name;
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
        requireState(!account.disabled && email && email === normalize(user.get('email')), 'The approved email must match the canonical Auth address.');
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
    const disclosure = { assignedAt: assignment.assignedAt, matchId };
    for (const key of restricted) {
      if (projection[key] !== undefined) disclosure[key] = projection[key];
    }
    const preview = { mentorKey, matchId, subject, operatorUid, consentRef: consentRef?.trim() ?? '',
      fields: requested, projection, previousVersion: existing.updateTime ?? null,
      disclosureVersion: priorDisclosure?.updateTime ?? null };
    const hash = digest(JSON.stringify(preview));
    if (confirmation === undefined) return { hash, preview };
    requireState(confirmation === hash, 'Approval hash differs. Review a fresh preview for the current assignment.');
    const approvedAt = FieldValue.serverTimestamp();
    tx.set(output, { ...projection, approvedAt });
    if (disclosureRef) tx.set(disclosureRef, { ...disclosure, approvedAt });
    return { hash, published: true, path: output.path };
  }, confirmation === undefined ? { readOnly: true } : undefined);
}

async function main() {
  const { values } = parseArgs({ options: {
    live: { type: 'boolean' }, emulator: { type: 'boolean' }, 'mentor-key': { type: 'string' },
    operator: { type: 'string' }, subject: { type: 'string' }, fields: { type: 'string' },
    'consent-ref': { type: 'string' }, 'canonical-profile': { type: 'boolean' }, confirm: { type: 'string' },
    uid: { type: 'string' }, workbook: { type: 'string' }, bulk: { type: 'boolean' }
  } });
  requireState(Boolean(values.live) !== Boolean(values.emulator), 'Choose --live or --emulator.');
  const canonicalMode = values['canonical-profile'] || values.uid !== undefined || values.bulk;
  requireState(canonicalMode
    ? values.workbook && !values['mentor-key'] && !values['consent-ref']
      && (values.bulk ? !values.uid && !values.subject && !values.fields : values.uid && values.subject && values.fields)
    : values['mentor-key'] && (!values.workbook || !values['consent-ref']),
  'Use --workbook with --bulk or --uid for canonical enrichment, or with --mentor-key for verified contact.');
  const { app, target } = initializeScriptFirebase({ live: values.live, requireFirestore: true, demoProject: 'demo-mentor-import' });
  try {
    const common = { db: getFirestore(app), auth: getAuth(app), operatorUid: values.operator,
      subject: values.subject, fields: values.fields?.split(',').map(field => field.trim()).filter(Boolean) ?? [],
      confirmation: values.confirm };
    const result = canonicalMode
      ? await enrichCanonicalProfile({ ...common, target, uid: values.uid,
        workbook: loadV2Workbook(values.workbook), bulk: values.bulk })
      : await publishAssignmentProfile({ ...common, target, mentorKey: values['mentor-key'], consentRef: values['consent-ref'],
        workbook: values.workbook ? loadV2Workbook(values.workbook) : undefined });
    if (result.held) process.exitCode = 2;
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
