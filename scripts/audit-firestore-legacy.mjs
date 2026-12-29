import { createHmac, randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { profileFields, sharedProfileParity } from './shared-profile-parity.mjs';
import { verifiedReceipt } from './invitation-receipt.mjs';
import { DocumentReference, getFirestore, Timestamp } from 'firebase-admin/firestore';
import { ensurePrivateDirectory, initializeScriptFirebase, mentorIdentityCompatible } from './firebase-script-utils.mjs';
import { authInventory, encode, outputRoot, project, sameFirestoreValue } from './migration-recovery.mjs';

const { values } = parseArgs({ options: {
  live: { type: 'boolean' }, emulator: { type: 'boolean' },
  integrity: { type: 'boolean' },
  'max-documents': { type: 'string', default: '2000' },
  'max-operations': { type: 'string', default: '5000' }
} });
if (Boolean(values.live) === Boolean(values.emulator)) throw new Error('Choose exactly one of --live or --emulator.');

function positiveLimit(option) {
  const value = Number(values[option]);
  if (!/^[1-9][0-9]*$/.test(values[option]) || !Number.isSafeInteger(value)) {
    throw new Error(`--${option} must be a positive integer.`);
  }
  return value;
}
const limits = { documents: positiveLimit('max-documents'), operations: positiveLimit('max-operations') };

const retired = ['adminMentors', 'mentees', 'mentorBindings', 'mentors'];
const retained = new Set(['users', 'menteeProfiles', 'mentorProfiles', 'matches', 'mentorAssignments',
  'privateIntake', 'invitations', 'passwordResetSessions', 'architectureMigrationJournal']);
const legacy = new Set([...retired, 'mentorInvitations',
  'mentorSharedProfiles', 'menteeSharedMentorProfiles']);
const reportKey = randomBytes(32);
const opaque = name => createHmac('sha256', reportKey).update(name).digest('hex');
const redact = name => /@|^[+\d][\d ().-]{6,}$/.test(name) ? '#' + opaque(name) : name;
const shape = name => name.split('/').map((part, index) => index % 2 ? '{id}' : redact(part)).join('/');
const identifier = ref => opaque(ref.path);
const typeOf = value => {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value !== 'object') return typeof value === 'bigint' ? 'integer' : typeof value === 'number' ? 'double' : typeof value;
  if (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) return 'map';
  return encode(value).type;
};

function fields(value, prefix, found) {
  const type = typeOf(value);
  if (prefix.length) {
    const key = JSON.stringify(prefix);
    const entry = found.get(key) ?? { path: prefix, types: {} };
    entry.types[type] = (entry.types[type] ?? 0) + 1;
    found.set(key, entry);
  }
  if (type === 'map') {
    for (const [key, child] of Object.entries(value)) fields(child, [...prefix, redact(key)], found);
  } else if (type === 'array') {
    for (const child of value) fields(child, [...prefix, null], found);
  }
}

async function inventory(db) {
  const collections = new Set();
  const documents = new Map();
  const usage = { documentReferences: 0, operations: 0 };
  async function read(operation) {
    if (usage.operations >= limits.operations) throw new Error('Inventory exceeded --max-operations. No report was written.');
    usage.operations++;
    return operation();
  }
  async function visit(collection) {
    collections.add(collection.path);
    const refs = await read(() => collection.listDocuments());
    usage.documentReferences += refs.length;
    if (usage.documentReferences > limits.documents) throw new Error('Inventory exceeded --max-documents. No report was written.');
    for (let start = 0; start < refs.length; start += 100) {
      for (const snapshot of await read(() => db.getAll(...refs.slice(start, start + 100)))) {
        if (snapshot.exists) documents.set(snapshot.ref.path, snapshot);
        // Missing parent documents can still have descendants.
        const children = await read(() => snapshot.ref.listCollections());
        if (!snapshot.exists && !children.length) throw new Error('Document disappeared during inventory. No report was written.');
        for (const child of children) await visit(child);
      }
    }
  }
  for (const collection of await read(() => db.listCollections())) await visit(collection);
  return { collections, documents, usage };
}

function summarize({ collections, documents }) {
  const groups = new Map();
  for (const path of collections) {
    const pattern = shape(path);
    const group = groups.get(pattern) ?? { instances: [], fields: new Map(), documents: [] };
    group.instances.push(opaque(path));
    groups.set(pattern, group);
  }
  for (const snapshot of documents.values()) {
    const group = groups.get(shape(snapshot.ref.parent.path));
    const found = new Map();
    fields(snapshot.data(), [], found);
    group.documents.push({ id: identifier(snapshot.ref), collection: opaque(snapshot.ref.parent.path),
      fieldPaths: [...found.values()].map(entry => entry.path) });
    for (const [key, entry] of found) {
      const total = group.fields.get(key) ?? { path: entry.path, present: 0, nullDocuments: 0, types: {} };
      total.present++;
      if (entry.types.null) total.nullDocuments++;
      for (const [type, count] of Object.entries(entry.types)) total.types[type] = (total.types[type] ?? 0) + count;
      group.fields.set(key, total);
    }
  }
  return [...groups].sort(([left], [right]) => left.localeCompare(right)).map(([path, group]) => {
    const root = path.split('/')[0];
    return { path, classification: path === 'mentorProfiles/{id}/recommendationAccess' ? 'legacy' : retained.has(root) ? 'canonical' : legacy.has(root) ? 'legacy' : 'unclassified',
      instances: group.instances, documentCount: group.documents.length, documents: group.documents,
      fields: [...group.fields.values()].map(field => ({ ...field, missing: group.documents.length - field.present })) };
  });
}

function compare(documents) {
  const findings = [];
  const get = (collection, id) => typeof id === 'string' && id ? documents.get(collection + '/' + id) : undefined;
  const report = (source, field, status, target) => findings.push({
    collection: shape(source.ref.parent.path), document: identifier(source.ref), field: redact(field), status,
    ...(target ? { targetCollection: shape(target.ref.parent.path), targetDocument: identifier(target.ref) } : {})
  });
  function compareFields(source, target, mapping) {
    for (const [from, to] of Object.entries(mapping)) {
      const before = source.get(from);
      if (before === undefined) continue;
      const after = target?.get(to);
      report(source, from, !target ? 'missing-target' : after === undefined ? 'missing-field'
        : sameFirestoreValue(before, after) ? 'equal' : 'different', target);
    }
  }
  function reviewUnmapped(source, mapped) {
    for (const field of Object.keys(source.data()).filter(field => !mapped.includes(field))) {
      report(source, field, 'legacy-only-or-unmapped');
    }
  }
  const owners = new Map();
  for (const source of documents.values()) {
    if (source.ref.parent.path !== 'users' || source.get('role') !== 'mentor') continue;
    const key = source.get('mentorKey');
    if (typeof key !== 'string' || !key || key.includes('/')) {
      report(source, 'mentorKey', 'missing-or-invalid-identity');
      continue;
    }
    const candidates = owners.get(key) ?? [];
    candidates.push(source);
    owners.set(key, candidates);
  }
  for (const candidates of owners.values()) {
    if (candidates.length > 1) for (const source of candidates) report(source, 'mentorKey', 'identity-conflict');
  }
  for (const [documentPath, source] of documents) {
    const [collection, id] = documentPath.split('/');
    if (source.ref.parent.path !== collection) {
      if (legacy.has(collection)) for (const field of Object.keys(source.data())) report(source, field, 'legacy-descendant-review');
      continue;
    }
    if (collection === 'mentees') {
      const user = get('users', id);
      const assignment = get('mentorAssignments', source.get('selectedMentorKey'));
      const match = get('matches', source.get('selectedMatchId'));
      const userFields = { email: 'email', status: 'status', createdAt: 'createdAt',
        firstSelectionAt: 'firstSelectionAt', feedbackActionCount: 'feedbackActionCount',
        selectedMatchId: 'selection.matchId', selectedMentorKey: 'selection.mentorKey' };
      const profileFields = { firstName: 'firstName', lastName: 'lastName', displayName: 'displayName', cohort: 'cohort' };
      compareFields(source, user, userFields);
      compareFields(source, get('menteeProfiles', id), profileFields);
      compareFields(source, assignment, { selectedAt: 'assignedAt' });
      compareFields(source, match, { selectedMentorRank: 'rank' });
      if (!user || user.get('role') !== 'mentee' || (source.get('email') !== undefined
          && user.get('email') !== undefined && source.get('email') !== user.get('email'))) {
        report(source, 'identity', user ? 'identity-conflict' : 'missing-target', user);
      }
      reviewUnmapped(source, [...Object.keys(userFields), ...Object.keys(profileFields), 'selectedAt', 'selectedMentorRank']);
    } else if (collection === 'adminMentors' || collection === 'mentorBindings') {
      const candidates = owners.get(id) ?? [];
      const user = candidates.length === 1 ? candidates[0] : undefined;
      if (!user) report(source, 'mentorKey', candidates.length ? 'identity-conflict' : 'missing-target');
      if (collection === 'adminMentors') {
        compareFields(source, user, { mentorEmail: 'email' });
        compareFields(source, get('mentorProfiles', user?.id), { mentorFullName: 'displayName' });
        reviewUnmapped(source, ['mentorEmail', 'mentorFullName']);
      } else {
        report(source, 'uid', !user ? 'unresolved' : source.get('uid') === user.id ? 'equal' : 'identity-conflict', user);
        reviewUnmapped(source, ['uid']);
      }
    } else if (collection === 'matches') {
      compareFields(source, source, { menteeId: 'menteeUid', mentorId: 'mentorUid' });
      if (source.get('menteeId') !== undefined && source.get('menteeUid') !== undefined
          && source.get('menteeId') !== source.get('menteeUid')) report(source, 'menteeId', 'identity-conflict');
    } else if (values.integrity && ['mentorInvitations', 'mentorSharedProfiles', 'menteeSharedMentorProfiles'].includes(collection)) {
      // The V3 audit compares typed history and audience views, not top-level legacy fields.
      continue;
    } else if (collection === 'mentorInvitations') {
      const target = get('invitations', id);
      for (const field of Object.keys(source.data())) {
        const copied = target?.get(field);
        report(source, field, !target ? 'missing-target' : copied !== undefined
          && sameFirestoreValue(source.get(field), copied) ? 'equal' : 'receipt-evidence-review', target);
      }
    } else if (collection === 'mentorSharedProfiles' || collection === 'menteeSharedMentorProfiles') {
      const assignment = get('mentorAssignments', id);
      const mentorFacing = collection === 'mentorSharedProfiles';
      const subject = assignment?.get(mentorFacing ? 'menteeUid' : 'mentorUid');
      const recipient = assignment?.get(mentorFacing ? 'mentorUid' : 'menteeUid');
      const profile = get(mentorFacing ? 'menteeProfiles' : 'mentorProfiles', subject);
      const disclosure = recipient ? get('mentorAssignments/' + id + '/disclosures', recipient) : undefined;
      const current = assignment && source.get('assignedAt') !== undefined
        && sameFirestoreValue(source.get('assignedAt'), assignment.get('assignedAt'))
        && source.get('menteeUid') === assignment.get('menteeUid')
        && (source.get('mentorUid') === undefined || source.get('mentorUid') === assignment.get('mentorUid'));
      if (!current) {
        for (const field of Object.keys(source.data())) report(source, field, 'historical-or-conflicting-assignment');
        continue;
      }
      const general = ['displayName', ...['summary', 'personalBackground', 'professionalBackground', 'goals', 'interests', 'hobbies']
        .flatMap(field => [field + 'En', field + 'He'])];
      const restricted = ['email', 'phone', 'matchReasonsEn', 'matchReasonsHe', 'assignedAt', 'approvedAt'];
      compareFields(source, profile, Object.fromEntries(general.map(field => [field, field])));
      const exactDisclosure = disclosure && assignment.get('matchId') !== undefined
        && disclosure.get('matchId') === assignment.get('matchId')
        && sameFirestoreValue(disclosure.get('assignedAt'), assignment.get('assignedAt'));
      compareFields(source, exactDisclosure ? disclosure : undefined, Object.fromEntries(restricted.map(field => [field, field])));
      reviewUnmapped(source, [...general, ...restricted]);
    } else if (legacy.has(collection)) {
      reviewUnmapped(source, []);
    }
  }
  return findings;
}

// Reuse the recursive inventory. No Firestore requests are issued by these checks.
function inspectIntegrity(documents, accounts) {
  const findings = [];
  const counts = {};
  const validId = id => typeof id === 'string' && id.length > 0 && !id.includes('/');
  const get = (root, id) => validId(id) ? documents.get(root + '/' + id)?.data() : undefined;
  const email = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
  const auth = new Map(accounts.map(account => [account.uid, account]));
  const seen = new Map();
  const evidence = { selections: 0, selectedMatches: 0, assignments: 0, pending: 0, approved: 0, revoked: 0,
    rootReasons: 0, rootAreas: 0, recommendationLookups: 0, originalReceipts: 0, sharedProfiles: 0 };
  const retirement = Object.fromEntries([...retired, 'menteeId', 'mentorId'].map(key => [key, 0]));
  function checkReferences(value, review) {
    if (value instanceof DocumentReference) {
      if (!documents.has(value.path)) review('unresolved-document-reference');
    } else if (Array.isArray(value)) {
      for (const item of value) checkReferences(item, review);
    } else if (value && Object.getPrototypeOf(value) === Object.prototype) {
      for (const item of Object.values(value)) checkReferences(item, review);
    }
  }
  function flag(path, issue, field) {
    counts[issue] = (counts[issue] ?? 0) + 1;
    findings.push({ collection: shape(path.slice(0, path.lastIndexOf('/'))), document: opaque(path), issue,
      ...(field ? { field: redact(field) } : {}) });
  }
  function unique(path, issue, ...parts) {
    if (parts.some(part => part == null || part === '')) return;
    const key = JSON.stringify([issue, encode(parts)]);
    if (!seen.has(key)) seen.set(key, { issue, records: [] });
    seen.get(key).records.push(path);
  }
  for (const account of accounts) {
    const path = 'auth/' + account.uid;
    if (!get('users', account.uid)) flag(path, 'auth-without-user');
    unique(path, 'duplicate-auth-email', email(account.email));
  }
  for (const [recordPath, snapshot] of documents) {
    const segments = recordPath.split('/');
    const [root, id, child, subId] = segments;
    const data = snapshot.data();
    const review = (issue, field) => flag(recordPath, issue, field);
    checkReferences(data, review);
    if (retired.includes(root)) {
      retirement[root]++;
      review('retired-collection-present');
    }
    if (child) {
      const parent = get(root, id);
      if (!documents.has(segments.slice(0, -2).join('/'))) review('missing-parent-review');
      if (segments.length > 4) {
        review('unexpected-nesting');
        continue;
      }
      if (root === 'mentorProfiles' && child === 'recommendationAccess') {
        evidence.recommendationLookups++;
        const match = get('matches', data.matchId);
        if (match?.mentorUid !== id || match?.menteeUid !== subId) review('stale-recommendation-lookup');
      } else if (root === 'privateIntake' && child === 'matchReasons') {
        const match = get('matches', subId);
        if (!match || data.matchId !== subId || data.mentorUid !== id || match.mentorUid !== id
          || match.menteeUid !== data.menteeUid) review('private-reason-owner-conflict');
      } else if (root === 'mentorAssignments' && child === 'disclosures') {
        if (!parent || ![parent.mentorUid, parent.menteeUid].includes(subId) || parent.matchId !== data.matchId
          || !sameFirestoreValue(parent.assignedAt, data.assignedAt) || !(data.approvedAt instanceof Timestamp)) {
          review('historical-or-conflicting-disclosure');
        }
      } else if (root === 'matches' && ['menteeView', 'mentorView'].includes(child)) {
        if (subId !== 'details' || Object.entries(data).some(([key, value]) =>
          !/^(reasons|matchedAreas)(En|He)$/.test(key) || !Array.isArray(value)
          || value.some(item => typeof item !== 'string' || !item.trim()))) review('unexpected-audience-view');
      } else review('unclassified-descendant');
      continue;
    }
    if (root === 'users') {
      const account = auth.get(id);
      const address = email(data.email);
      unique(recordPath, 'duplicate-user-email', address);
      if (!account) review('user-without-auth');
      else if (!address || email(account.email) !== address) review('auth-email-conflict');
      if (account?.disabled) review('disabled-account-review');
      if (data.role === 'mentor' && account && !mentorIdentityCompatible(account, address)) review('mentor-auth-conflict');
      if (['mentee', 'mentor'].includes(data.role)) {
        if (!get(data.role + 'Profiles', id)) review('missing-role-profile');
      } else if (data.role !== 'admin') review('unknown-role');
      if (['selectedMentorKey', 'selectedMatchId', 'selectedMentorRank', 'selectedAt'].some(key => Object.hasOwn(data, key))) {
        review('legacy-selection-pointer');
      }
      if (data.selection !== undefined) {
        evidence.selections++;
        const lock = data.selection;
        const assignment = get('mentorAssignments', lock?.mentorKey);
        if (data.role !== 'mentee' || !assignment || assignment.menteeUid !== id
          || !validId(lock?.matchId) || assignment.matchId !== lock.matchId
          || Object.keys(lock).length !== 2) review('unmatched-selection');
      }
    } else if (root === 'mentorProfiles' || root === 'menteeProfiles') {
      const role = root === 'mentorProfiles' ? 'mentor' : 'mentee';
      if (data.uid !== id || get('users', id)?.role !== role) review('profile-owner-conflict');
      if (Object.keys(data).some(key => key !== 'uid' && !profileFields.includes(key))) review('profile-field-outside-allowlist');
    } else if (root === 'privateIntake') {
      const owner = get('users', id);
      if (!owner) review('intake-without-user');
      else if (data.uid !== id || data.role !== owner.role) review('intake-owner-conflict');
    } else if (root === 'matches') {
      for (const alias of ['menteeId', 'mentorId']) {
        if (Object.hasOwn(data, alias)) {
          retirement[alias]++;
          review('retired-match-alias-present', alias);
        }
      }
      const { menteeUid, mentorUid, mentorKey, rank } = data;
      if (!['number', 'bigint'].includes(typeof rank) || !Number.isSafeInteger(Number(rank)) || Number(rank) < 1) {
        review('invalid-match-rank');
      }
      if (['email', 'phone', 'mentorEmail', 'mentorPhone', 'menteeEmail', 'menteePhone',
        'mentorReasons', 'mentorReasonsEn', 'mentorReasonsHe'].some(key => Object.hasOwn(data, key))) {
        review('restricted-field-on-match-root');
      }
      const mentor = get('users', mentorUid);
      if (get('users', menteeUid)?.role !== 'mentee' || mentor?.role !== 'mentor'
        || !validId(mentorKey) || mentor.mentorKey !== mentorKey) review('match-owner-conflict');
      unique(recordPath, 'duplicate-match-pair', menteeUid, mentorUid);
      unique(recordPath, 'duplicate-mentee-rank', menteeUid, rank);
      if (data.decision === 'selected') {
        evidence.selectedMatches++;
        if (get('mentorAssignments', mentorKey)?.matchId !== id) review('unmatched-selected-match');
      }
      if (Object.hasOwn(data, 'reasons')) evidence.rootReasons++;
      if (Object.hasOwn(data, 'matchedAreas')) evidence.rootAreas++;
      const view = get(recordPath + '/menteeView', 'details');
      for (const field of ['reasons', 'matchedAreas']) {
        const original = data[field];
        if (original === undefined) continue;
        const locales = Array.isArray(original) ? { en: original, he: original } : original;
        if (!locales || typeof locales !== 'object' || Object.keys(locales).some(key => !['en', 'he'].includes(key))) {
          review('unmapped-root-content', field);
          continue;
        }
        for (const [locale, suffix] of [['en', 'En'], ['he', 'He']]) {
          if (locales[locale] !== undefined && !sameFirestoreValue(locales[locale], view?.[field + suffix])) {
            review('root-view-mismatch', field + suffix);
          }
        }
      }
    } else if (root === 'mentorAssignments') {
      const { menteeUid, mentorUid, matchId, assignedAt, accessState, accessFor } = data;
      evidence.assignments++;
      if (accessState === undefined) evidence.pending++;
      else if (accessState === 'approved' || accessState === 'revoked') evidence[accessState]++;
      unique(recordPath, 'duplicate-assigned-mentee', menteeUid);
      unique(recordPath, 'duplicate-assigned-mentor', mentorUid);
      const match = get('matches', matchId);
      const lock = get('users', menteeUid)?.selection;
      if (!(assignedAt instanceof Timestamp) || match?.decision !== 'selected' || match.mentorKey !== id
        || match.mentorUid !== mentorUid || match.menteeUid !== menteeUid
        || lock?.mentorKey !== id || lock.matchId !== matchId) review('assignment-lock-match-conflict');
      if ([accessState, accessFor, data.accessChangedAt, data.accessChangedBy].some(value => value !== undefined)) {
        if (!['approved', 'revoked'].includes(accessState) || !(assignedAt instanceof Timestamp)
          || ![menteeUid, mentorUid, matchId].every(validId)
          || !sameFirestoreValue(accessFor, { menteeUid, mentorUid, matchId, assignedAt })
          || !(data.accessChangedAt instanceof Timestamp) || !validId(data.accessChangedBy)) review('invalid-access-evidence');
      }
      if (data.portalMenteeUid !== undefined || data.portalAssignmentAt !== undefined) {
        if (data.portalMenteeUid !== menteeUid || !sameFirestoreValue(data.portalAssignmentAt, assignedAt)) review('stale-portal-marker');
      }
      if (data.invitationId !== undefined) {
        const job = get('invitations', data.invitationId);
        const receipt = job?.kind === 'mentor' && job.dispatchable === true ? job
          : job?.recipientUid === mentorUid ? verifiedReceipt(job) : undefined;
        if (!receipt || receipt.mentorKey !== id || receipt.menteeUid !== menteeUid
          || !sameFirestoreValue(receipt.assignedAt, assignedAt)) review('invitation-pointer-conflict');
      }
    } else if (root === 'mentorInvitations') {
      evidence.originalReceipts++;
      const copy = get('invitations', id);
      if (copy?.kind !== 'mentor' || copy.dispatchable !== false || copy.sourcePath !== recordPath
        || copy.history !== JSON.stringify(encode(data))) review('missing-or-different-receipt-copy');
      if (data.state !== 'sent') review('legacy-dispatch-review');
    } else if (root === 'invitations' && data.kind === 'mentor') {
      if (data.dispatchable === false && !verifiedReceipt(data)) review('unverified-canonical-receipt');
      if (data.dispatchable === true && ['approved', 'preparing', 'sending', 'uncertain', 'failed'].includes(data.state)) {
        const assignment = get('mentorAssignments', data.mentorKey);
        if (assignment?.invitationId !== id || assignment.accessState !== 'approved'
          || assignment.menteeUid !== data.menteeUid || !sameFirestoreValue(assignment.assignedAt, data.assignedAt)
          || get('users', assignment.mentorUid)?.email !== data.recipient) review('dispatch-context-review');
      }
      if (data.resendOf) {
        const previous = get('invitations', data.resendOf);
        const receipt = previous?.kind === 'mentor' && previous.dispatchable === true ? previous : verifiedReceipt(previous);
        if (receipt?.state !== 'sent' || receipt.mentorKey !== data.mentorKey || receipt.menteeUid !== data.menteeUid
          || !sameFirestoreValue(receipt.assignedAt, data.assignedAt)
          || email(receipt.recipient) !== email(data.recipient)) review('resend-ancestry-conflict');
      }
    } else if (root === 'mentorSharedProfiles' || root === 'menteeSharedMentorProfiles') {
      const mentorFacing = root === 'mentorSharedProfiles';
      evidence.sharedProfiles++;
      const assignment = get('mentorAssignments', id);
      const recipient = mentorFacing ? assignment?.mentorUid : assignment?.menteeUid;
      const subject = mentorFacing ? assignment?.menteeUid : assignment?.mentorUid;
      const parity = sharedProfileParity({ v3: true, mentorFacing, mentorKey: id, legacy: data, assignment,
        mentor: get('users', assignment?.mentorUid), mentee: get('users', assignment?.menteeUid),
        profile: get(mentorFacing ? 'menteeProfiles' : 'mentorProfiles', subject),
        match: get('matches', assignment?.matchId),
        view: validId(assignment?.matchId) ? get('matches/' + assignment.matchId + (mentorFacing ? '/mentorView' : '/menteeView'), 'details') : undefined,
        disclosure: get('mentorAssignments/' + id + '/disclosures', recipient) });
      for (const hold of parity) review('shared-profile-' + hold.cause, hold.field);
    }
  }
  for (const { issue, records } of seen.values()) {
    if (records.length > 1) for (const path of records) flag(path, issue);
  }
  return { authAccounts: accounts.length, retirement, evidence, counts, findings };
}

const { app, target } = initializeScriptFirebase({ live: values.live, requireFirestore: true, demoProject: 'demo-legacy-inventory' });
try {
  if (values.live && target !== project) throw new Error('Unexpected live project.');
  ensurePrivateDirectory(outputRoot);
  const db = getFirestore(app);
  db.settings({ useBigInt: true });
  const snapshot = await inventory(db);
  const integrity = values.integrity ? inspectIntegrity(snapshot.documents, await authInventory(getAuth(app))) : undefined;
  const report = {
    integrity,
    target, capturedAt: new Date().toISOString(), documentCount: snapshot.documents.size, limits, usage: snapshot.usage,
    limitations: [
      integrity ? 'Auth metadata is paginated separately. No credential verification.' : 'Firestore only. Auth identity and credentials are outside this report.',
      'The recursive inventory is not a single point-in-time snapshot. Run with writers paused for cleanup decisions.',
      'Identifiers are pseudonyms scoped to this report. Names resembling email addresses or phone numbers are redacted.',
      'A null path segment denotes an array element. Types count occurrences and missing/null counts are per document.',
      'Limits count listed document references and SDK calls. SDK listing calls may paginate internally.',
      'Equal values do not establish consent, receipt equivalence, or safe deletion.'
    ],
    collections: summarize(snapshot),
    comparisons: compare(snapshot.documents),
    deletionBlockers: [
      'Retain shared projections pending V3 parity, consent, archive and deployed-consumer review.',
      'Verify canonical sent receipts and retired legacy workers before releasing the original invitation hold.',
      'Legacy aliases, historical tooling, and rollback evidence require separate dependency verification.'
    ]
  };
  const directory = mkdtempSync(path.join(outputRoot, 'legacy-inventory-'));
  const output = path.join(directory, 'inventory.json');
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  console.log(output);
  if (integrity) {
    const { authAccounts, retirement, evidence, counts } = integrity;
    const comparisons = {};
    for (const { status } of report.comparisons) comparisons[status] = (comparisons[status] ?? 0) + 1;
    console.error(JSON.stringify({ target, capturedAt: report.capturedAt, documents: report.documentCount,
      authAccounts, retirement, evidence, counts, comparisons, usage: snapshot.usage }, null, 2));
  }
} finally {
  await deleteApp(app);
}
