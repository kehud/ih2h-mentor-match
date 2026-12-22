import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs, isDeepStrictEqual } from 'node:util';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { digest, initializeScriptFirebase } from './firebase-script-utils.mjs';
import { authInventory, encode } from './migration-recovery.mjs';

const rootFields = new Set(['menteeUid', 'mentorUid', 'mentorKey', 'menteeId', 'mentorId', 'rank', 'matchScore',
  'decision', 'generatedAt', 'mentorDisplayName', 'mentorBio', 'mentorProfessionalBackground', 'mentorInterests',
  'reasons', 'matchedAreas']);
// Scope the authorized intake comparison to the reviewed historical projection.
const approvedProfileSource = '9aa97f41977a1d86041d0c27d7fae0acc6cd452a1cf5b1df4ee43c664db90269';
const approvedMatch = 'cbd19e008ac867bdec99bee02b280a5d83dd4a770aa2b8a2ecee4e8a73a0e2bf';
const profileColumns = {
  goals: 'Goals', hobbies: 'Hobbies', interests: 'Interests',
  professionalBackground: 'ProfessionalBackground', summary: 'Bio'
};
const detailFields = new Set(['reasonsEn', 'reasonsHe', 'matchedAreasEn', 'matchedAreasHe']);
const validDetails = value => Array.isArray(value) && value.every(line => typeof line === 'string' && line.trim());
const containsContact = value => typeof value === 'string'
  ? /[\w.+%-]+@[\w.-]+\.[A-Za-z]{2,}|(?:\+?\d[ .()-]?){9,}/.test(value)
  : value && typeof value === 'object' && Object.values(value).some(containsContact);
const { values } = parseArgs({ options: {
  live: { type: 'boolean' }, emulator: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
  confirm: { type: 'string' }, backup: { type: 'string' }, 'writers-paused': { type: 'boolean' }
} });
function check(condition, message) {
  if (!condition) throw new Error(message);
}
check(Boolean(values.live) !== Boolean(values.emulator) && Boolean(values['dry-run']) !== Boolean(values.confirm)
  && (!values.confirm || (/^[a-f0-9]{64}$/.test(values.confirm) && values.backup && values['writers-paused'])),
'Choose --live or --emulator and --dry-run, or --confirm HASH with --backup and --writers-paused.');

function verifyBackup(directory, target) {
  const read = filename => {
    const file = path.join(directory, filename);
    const stat = lstatSync(file);
    check(stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077), 'Use private backup files.');
    return readFileSync(file);
  };
  const bytes = read('manifest.json');
  const manifest = JSON.parse(bytes);
  const now = Date.now();
  const start = Date.parse(manifest.startedAt);
  check(manifest.version === 1 && manifest.project === target && manifest.database === '(default)'
    && start <= Date.parse(manifest.finishedAt) && Date.parse(manifest.finishedAt) <= now
    && now - start < 7_200_000, 'Use a matching backup started within two hours.');
  function checked(filename) {
    const file = read(filename);
    check(digest(file) === manifest.checksums?.[filename], 'Backup checksum mismatch.');
    return JSON.parse(file);
  }
  const docs = checked('firestore.json').documents;
  const accounts = checked('auth-metadata.json');
  const indexed = new Map(docs.map(doc => [doc.path, doc]));
  check(indexed.size === docs.length && docs.length === manifest.documents
    && accounts.length === manifest.accounts, 'Backup counts differ.');
  return { hash: digest(bytes), indexed, accounts: new Map(accounts.map(account => [account.uid, account])) };
}

const { app, target } = initializeScriptFirebase({
  live: values.live, requireFirestore: true, demoProject: 'demo-match-views-v3'
});
try {
  const db = getFirestore(app);
  db.settings({ useBigInt: true });
  const backup = values.backup ? verifyBackup(values.backup, target) : undefined;
  const accounts = new Map((await authInventory(getAuth(app))).map(account => [account.uid, account]));
  const email = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
  const identity = account => account ? [account.uid, email(account.email), account.disabled,
    account.metadata.creationTime, account.providers.map(provider => provider.providerId).sort()] : null;
  const report = await db.runTransaction(async tx => {
    const [matches, users, assignments, mentorShared, menteeShared] = await Promise.all(
      ['matches', 'users', 'mentorAssignments', 'mentorSharedProfiles', 'menteeSharedMentorProfiles']
        .map(name => tx.get(db.collection(name)))
    );
    const roles = new Map(users.docs.map(doc => [doc.id, doc]));
    const byKey = new Map(assignments.docs.map(doc => [doc.id, doc]));
    const projections = {
      menteeView: new Map(menteeShared.docs.map(doc => [doc.id, doc])),
      mentorView: new Map(mentorShared.docs.map(doc => [doc.id, doc]))
    };
    const holds = [];
    const evidence = new Map();
    const operations = [];
    const profileFieldsToFill = [];
    function hold(ref, field, issue) {
      holds.push({ record: digest(ref.path), field, issue });
    }
    function accountFor(doc) {
      const version = doc.exists ? encode(doc.updateTime) : null;
      evidence.set(doc.ref.path, version);
      if (backup && (!isDeepStrictEqual(backup.indexed.get(doc.ref.path)?.updateTime ?? null, version)
          || (doc.exists && !isDeepStrictEqual(backup.indexed.get(doc.ref.path)?.data, encode(doc.data()))))) {
        hold(doc.ref, 'backup', 'Document changed since backup.');
      }
    }
    if (values.live && !matches.docs.some(doc => digest(doc.ref.path) === approvedMatch)) {
      holds.push({ field: 'menteeProfile', issue: 'The reviewed historical match is missing.' });
    }
    for (const root of matches.docs) {
      accountFor(root);
      if (Object.keys(root.data()).some(field => !rootFields.has(field))) {
        hold(root.ref, 'snapshot', 'Unexpected root fields require privacy review before rollout.');
      }
      if (['mentorDisplayName', 'mentorBio', 'mentorProfessionalBackground', 'mentorInterests', 'reasons', 'matchedAreas']
        .some(field => containsContact(root.get(field)))) {
        hold(root.ref, 'snapshot', 'Potential contact in recommendation data requires privacy review.');
      }
      const { menteeUid, mentorUid, mentorKey } = root.data();
      if (roles.get(menteeUid)?.get('role') !== 'mentee' || roles.get(mentorUid)?.get('role') !== 'mentor'
          || roles.get(mentorUid)?.get('mentorKey') !== mentorKey) {
        hold(root.ref, 'identity', 'Canonical role or match key disagrees.');
        continue;
      }
      for (const uid of [menteeUid, mentorUid]) {
        const user = roles.get(uid);
        accountFor(user);
        const account = accounts.get(uid);
        if (!account || !email(account.email) || email(account.email) !== email(user.get('email'))) {
          hold(root.ref, 'identity', 'Canonical role email and Auth identity do not agree.');
        }
        if (backup && !isDeepStrictEqual(identity(account), identity(backup.accounts.get(uid)))) {
          hold(root.ref, 'identity', 'Auth identity differs from backup.');
        }
        evidence.set('auth/' + uid, identity(account));
      }
      const a = byKey.get(mentorKey);
      const exact = a?.get('matchId') === root.id && a.get('menteeUid') === menteeUid
        && a.get('mentorUid') === mentorUid && a.get('assignedAt') instanceof Timestamp && root.get('decision') === 'selected';
      const refs = [root.ref.collection('menteeView').doc('details'), root.ref.collection('mentorView').doc('details'),
        db.doc(`privateIntake/${mentorUid}/matchReasons/${root.id}`)];
      if (exact) refs.push(a.ref.collection('disclosures').doc(menteeUid), a.ref.collection('disclosures').doc(mentorUid));
      const [menteeView, mentorView, intake, menteeDisclosure, mentorDisclosure] = await tx.getAll(...refs);
      for (const doc of [menteeView, mentorView, intake, menteeDisclosure, mentorDisclosure, a].filter(Boolean)) accountFor(doc);
      const canonicalIntake = !intake.exists || (intake.get('mentorUid') === mentorUid
        && intake.get('menteeUid') === menteeUid && intake.get('matchId') === root.id);
      if (!canonicalIntake) hold(root.ref, 'mentorReasons', 'Private reason owner differs.');
      function approved(doc, legacy = false) {
        if (!exact || !doc?.exists || !(doc.get('approvedAt') instanceof Timestamp)
          || !isDeepStrictEqual(doc.get('assignedAt'), a.get('assignedAt'))) return undefined;
        if (legacy ? doc.get('menteeUid') !== menteeUid || doc.get('mentorUid') !== mentorUid
          : doc.get('matchId') !== root.id) return undefined;
        return doc;
      }
      if (values.live && digest(root.ref.path) === approvedMatch) {
        const source = projections.mentorView.get(mentorKey);
        const user = roles.get(menteeUid);
        if (!source || digest(source.ref.path) !== approvedProfileSource || !approved(source, true)
            || user.get('selection.matchId') !== root.id || user.get('selection.mentorKey') !== mentorKey) {
          hold(root.ref, 'menteeProfile', 'The approved historical projection no longer matches the selected assignment.');
        } else {
          const [profile, personIntake] = await tx.getAll(
            db.doc(`menteeProfiles/${menteeUid}`), db.doc(`privateIntake/${menteeUid}`));
          for (const doc of [source, profile, personIntake]) accountFor(doc);
          if (profile.get('uid') !== menteeUid || personIntake.get('uid') !== menteeUid
              || personIntake.get('role') !== 'mentee') {
            hold(root.ref, 'menteeProfile', 'Canonical profile or stored intake identity disagrees.');
          } else {
            const additions = {};
            for (const [field, column] of Object.entries(profileColumns)) {
              for (const suffix of ['En', 'He']) {
                const key = field + suffix;
                const legacyValue = source.get(key);
                const raw = personIntake.get(`v2.fields.mentee${column}${suffix}`);
                const intakeValue = Array.isArray(raw) ? (validDetails(raw) ? raw.join('\n') : undefined) : raw;
                if (typeof legacyValue !== 'string' || !legacyValue.trim() || legacyValue.length > 2000
                    || containsContact(legacyValue) || legacyValue !== intakeValue) {
                  hold(root.ref, 'menteeProfile.' + key, 'Approved projection and stored intake do not provide identical safe text.');
                  continue;
                }
                const existing = profile.get(key);
                if (existing === undefined) additions[key] = legacyValue;
                else if (existing !== legacyValue) hold(root.ref, 'menteeProfile.' + key, 'Existing value differs. Preserve it.');
              }
            }
            profileFieldsToFill.push(...Object.keys(additions));
            if (profileFieldsToFill.length) operations.push({ view: profile, additions });
          }
        }
      }
      for (const [index, view, disclosureDoc] of [[0, menteeView, menteeDisclosure], [1, mentorView, mentorDisclosure]]) {
        const audience = index ? 'mentorView' : 'menteeView';
        for (const [field, value] of Object.entries(view.data() ?? {})) {
          if (!detailFields.has(field) || !validDetails(value) || containsContact(value)) {
            hold(root.ref, audience, 'Existing view has unexpected fields, invalid arrays or potential contact.');
            break;
          }
        }
        const disclosure = approved(disclosureDoc);
        const legacyDoc = exact ? projections[audience].get(mentorKey) : undefined;
        if (legacyDoc) accountFor(legacyDoc);
        const legacy = approved(legacyDoc, true);
        if (exact && legacyDoc && !legacy) hold(root.ref, index ? 'mentorView' : 'menteeView', 'Legacy projection lacks exact approval evidence. Review any unique pair values.');
        if (legacy && (legacy.get('matchReasons') !== undefined || legacy.get('sharedInterests') !== undefined)) {
          hold(root.ref, index ? 'mentorView' : 'menteeView', 'Unlocalized legacy pair text needs reviewed language mapping.');
        }
        const additions = {};
        for (const locale of ['en', 'he']) {
          const suffix = locale === 'en' ? 'En' : 'He';
          for (const [field, primary, approvedField] of [
            ['reasons' + suffix, index ? (canonicalIntake ? intake.get('reasons')?.[locale] : undefined)
              : (Array.isArray(root.get('reasons')) ? root.get('reasons') : root.get('reasons')?.[locale]),
            'matchReasons' + suffix],
            ['matchedAreas' + suffix, index ? undefined
              : (Array.isArray(root.get('matchedAreas')) ? root.get('matchedAreas') : root.get('matchedAreas')?.[locale]),
            'sharedInterests' + suffix]
          ]) {
            const fieldPath = audience + '.' + field;
            const recipientSources = [disclosure?.get(approvedField), legacy?.get(approvedField)]
              .filter(value => value !== undefined);
            if (primary !== undefined && !validDetails(primary)) {
              hold(root.ref, fieldPath, 'Source field has an unexpected type.');
              continue;
            }
            if (recipientSources.some(value => typeof value !== 'string' || !value.trim())) {
              hold(root.ref, fieldPath, 'Recipient-approved source has an unexpected type.');
              continue;
            }
            const comparable = [primary?.join('\n'), ...recipientSources].filter(value => value !== undefined);
            if (comparable.some(value => value !== comparable[0])) {
              hold(root.ref, fieldPath, 'Directional sources disagree.');
              continue;
            }
            const existing = view.get(field);
            const source = primary ?? (recipientSources.length ? [recipientSources[0]] : undefined);
            if (source === undefined) continue;
            if (containsContact(source)) {
              hold(root.ref, fieldPath, 'Potential contact in directional details requires privacy review.');
              continue;
            }
            if (existing === undefined) additions[field] = source;
            else if (validDetails(existing) && (primary !== undefined
              ? !isDeepStrictEqual(existing, primary) : existing.join('\n') !== recipientSources[0])) {
              hold(root.ref, fieldPath, 'Existing view differs. Preserve it.');
            }
          }
        }
        if (Object.keys(additions).length) operations.push({ view, additions });
      }
    }
    if (operations.length > 400) holds.push({ issue: 'Atomic backfill limit exceeded.' });
    const confirmation = digest(JSON.stringify({ target, backup: backup?.hash,
      evidence: [...evidence].sort(([a], [b]) => a.localeCompare(b)),
      operations: operations.map(({ view, additions }) => [view.ref.path, additions]) }));
    if (values.confirm) {
      check(!holds.length && values.confirm === confirmation, 'Backfill blocked. Review a fresh zero-hold preview.');
      for (const { view, additions } of operations) {
        if (view.exists) tx.update(view.ref, additions);
        else tx.create(view.ref, additions);
      }
    }
    return { target, matches: matches.size, viewsToFill: operations.length - Number(profileFieldsToFill.length > 0),
      profileFieldsToFill, holds, confirmation };
  }, { readOnly: !values.confirm });
  console.log(JSON.stringify(report, null, 2));
  if (report.holds.length) process.exitCode = 1;
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await deleteApp(app);
}
