import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import XLSX from 'xlsx';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import {
  digest, ensurePrivateDirectory, initializeScriptFirebase, mentorIdentityCompatible, mentorKeyForEmail,
  privatePath, provisionAccount, reserveProvisioning, validateProvisioningReservation
} from './firebase-script-utils.mjs';
import { exportCredentials } from './import-matches.mjs';
import { readMigrationWorkbook } from './migration-workbook-v2.mjs';

const blank = value => value == null || (typeof value === 'string' && !value.trim())
  || (Array.isArray(value) && !value.length);
const emailKey = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const present = object => Object.fromEntries(Object.entries(object).filter(([, value]) => !blank(value)));
const missing = (stored, values) => Object.fromEntries(Object.entries(present(values))
  .filter(([key]) => blank(stored?.[key])));
const localized = (row, field) => present({ en: row[field + 'En'], he: row[field + 'He'] });
const selectionFields = ['selectedMatchId', 'selectedMentorKey', 'selectedMentorRank', 'selectedAt'];

function requireState(condition, message) {
  if (!condition) throw new Error(message);
}

function indexBy(records, key) {
  const byKey = new Map();
  for (const record of records) {
    const value = key(record);
    if (!value) continue;
    const items = byKey.get(value) ?? [];
    items.push(record);
    byKey.set(value, items);
  }
  return byKey;
}

function timestampForNew(row, workbook, offset) {
  requireState(offset, `Matches row ${row.row}: new matches require a verified --new-match-offset (±HH:MM).`);
  const { y, m, d, H, M, S, u } = XLSX.SSF.parse_date_code(row.generatedAt.excelSerial,
    { date1904: workbook.dateSystem === 1904 });
  const date = new Date(0);
  date.setUTCFullYear(y, m - 1, d);
  date.setUTCHours(H, M, S, Math.round(u * 1000));
  const sign = offset.startsWith('-') ? -1 : 1;
  const minutes = sign * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4)));
  return Timestamp.fromMillis(date.getTime() - minutes * 60000);
}

async function listAccounts(auth) {
  const accounts = [];
  let pageToken;
  do {
    const page = await auth.listUsers(1000, pageToken);
    accounts.push(...page.users);
    pageToken = page.pageToken;
  } while (pageToken);
  return accounts;
}

function participantRows(rows) {
  return [
    ...rows.Mentees.map(row => ({ role: 'mentee', email: row.menteeEmail, name: row.menteeName, row })),
    ...rows.Mentors.map(row => ({ role: 'mentor', email: row.mentorEmail, name: row.mentorName, row }))
  ];
}

async function inspectOrWrite(db, workbook, participants, accounts, reservations, secret, offset, commit) {
  const authByEmail = indexBy(accounts, account => emailKey(account.email));
  const authUids = new Set(accounts.map(account => account.uid));
  const incomingByEmail = indexBy(workbook.rows.Matches, row => row.menteeEmail);
  return db.runTransaction(async tx => {
    const [users, mentees, directory, bindings] = await Promise.all(
      ['users', 'mentees', 'adminMentors', 'mentorBindings'].map(name => tx.get(db.collection(name)))
    );
    const rolesByUid = new Map(users.docs.map(doc => [doc.id, doc]));
    const profilesByUid = new Map(mentees.docs.map(doc => [doc.id, doc]));
    const bindingsByKey = new Map(bindings.docs.map(doc => [doc.id, doc]));
    const directoryByKey = new Map(directory.docs.map(doc => [doc.id, doc]));
    const rolesByEmail = indexBy(users.docs, doc => emailKey(doc.get('email')));
    const profilesByEmail = indexBy(mentees.docs, doc => emailKey(doc.get('email')));
    const directoryByEmail = indexBy(directory.docs, doc => emailKey(doc.get('mentorEmail')));
    const bindingsByUid = indexBy(bindings.docs, doc => doc.get('uid'));
    const people = new Map();
    for (const input of participants) {
      const { email, role, row } = input;
      const label = `${role === 'mentor' ? 'Mentors' : 'Mentees'} row ${row.row}`;
      const identities = authByEmail.get(email) ?? [];
      const [account] = identities;
      const reservation = reservations.get(email);
      const uid = account?.uid ?? reservation?.uid ?? `preview-${digest(email)}`;
      const userDoc = rolesByUid.get(uid);
      const legacyProfile = profilesByUid.get(uid);
      const directories = directoryByEmail.get(email) ?? [];
      requireState(identities.length <= 1 && !account?.disabled && account?.customClaims?.admin !== true
        && (!account?.customClaims?.role || account.customClaims.role === role)
        && (!account || role !== 'mentor' || mentorIdentityCompatible(account, email))
        && (!reservation || (account ? account.uid === reservation.uid : !authUids.has(reservation.uid)))
        && (!commit || account), `${label}: conflicting or unavailable Auth identity.`);
      requireState((!userDoc || (account && userDoc.get('role') === role && (blank(userDoc.get('email')) || emailKey(userDoc.get('email')) === email)))
        && (rolesByEmail.get(email) ?? []).every(doc => doc.id === uid)
        && (profilesByEmail.get(email) ?? []).every(doc => role === 'mentee' && doc.id === uid),
      `${label}: role or legacy identity conflict.`);
      requireState(role === 'mentor' ? !legacyProfile : (!legacyProfile || (account
        && (blank(legacyProfile.get('email')) || emailKey(legacyProfile.get('email')) === email))), `${label}: legacy mentee identity conflict.`);
      requireState(role === 'mentor' ? directories.length <= 1 : !directories.length,
        `${label}: mentor directory email conflict.`);
      const mentorKey = role === 'mentor' ? directories[0]?.id ?? mentorKeyForEmail(email, secret) : null;
      const directoryDoc = mentorKey && directoryByKey.get(mentorKey);
      const binding = mentorKey && bindingsByKey.get(mentorKey);
      requireState((!directoryDoc || emailKey(directoryDoc.get('mentorEmail')) === email)
        && (!binding || (account && binding.get('uid') === uid))
        && (bindingsByUid.get(uid) ?? []).every(doc => role === 'mentor' && doc.id === mentorKey)
        && (!userDoc?.get('mentorKey') || userDoc.get('mentorKey') === mentorKey),
      `${label}: conflicting mentor directory key or UID binding.`);
      people.set(email, { ...input, uid, account, userDoc, legacyProfile, directoryDoc, mentorKey, binding, label });
    }

    const writes = [];
    function write(ref, existing, fields) {
      if (!existing || Object.keys(fields).length) writes.push({ ref, existing, fields });
    }
    const matchSets = await Promise.all([...people.values()].map(async person => {
      const { email, role, uid } = person;
      const incoming = incomingByEmail.get(email) ?? [];
      const ref = db.doc(`${role}Profiles/${uid}`);
      const intake = db.doc(`privateIntake/${uid}`);
      const [canonical, privateDoc, ...relationship] = await Promise.all([
        tx.get(ref), tx.get(intake), ...(role === 'mentee' && incoming.length ? [
          tx.get(db.collection('matches').where('menteeId', '==', uid)),
          tx.get(db.collection('matches').where('menteeUid', '==', uid)),
          tx.get(db.collection('mentorAssignments').where('menteeUid', '==', uid))
        ] : [])
      ]);
      return { person, canonical, privateDoc, relationship, incoming };
    }));
    const counts = { provision: participants.filter(person => !authByEmail.has(person.email)).length,
      protectedMentees: 0, newMatches: 0, removedMatches: 0, updatedMatches: 0, privateReasons: 0 };

    for (const { person, canonical, privateDoc } of matchSets) {
      const { row, email, role, uid, account, legacyProfile, userDoc, mentorKey, directoryDoc, binding, label } = person;
      const { row: rowNumber, menteeEmail, mentorEmail, menteeName, mentorName, cohort, ...intakeFields } = row;
      const name = legacyProfile
        ? [legacyProfile.get('firstName'), legacyProfile.get('lastName')].filter(Boolean).join(' ')
        : directoryDoc?.get('mentorFullName');
      const [firstName, ...lastNames] = (name || canonical.get('displayName') || person.name || account?.displayName || '').trim().split(/\s+/);
      const storedCohorts = [legacyProfile?.get('cohort'), canonical.get('cohort')].filter(value => !blank(value));
      requireState(new Set([...storedCohorts, ...[cohort].filter(value => !blank(value))]).size <= 1,
        `${label}: cohort differs from the stored profile.`);
      const effectiveCohort = storedCohorts[0] ?? cohort;
      requireState((!canonical.exists || canonical.get('uid') === uid)
        && (!privateDoc.exists || (privateDoc.get('uid') === uid && privateDoc.get('role') === role)),
      `${label}: conflicting UID profile or private intake owner.`);
      const legacyNames = { firstName, lastName: lastNames.join(' ') };
      write(db.doc(`users/${uid}`), userDoc, userDoc
        ? missing(userDoc.data(), { email, mentorKey }) : { email, role, ...present({ mentorKey }) });
      write(canonical.ref, canonical.exists, canonical.exists
        ? missing(canonical.data(), { displayName: [firstName, ...lastNames].join(' '), cohort: effectiveCohort,
          ...(role === 'mentee' ? legacyNames : {}) })
        : { uid, ...present({ displayName: [firstName, ...lastNames].join(' '), cohort: effectiveCohort,
          ...(role === 'mentee' ? legacyNames : {}) }) });
      const privateV2 = privateDoc.get('v2');
      const priorFields = privateDoc.get('v2.fields');
      requireState([privateV2, priorFields].every(value => value === undefined
        || (value && Object.getPrototypeOf(value) === Object.prototype)),
      `${label}: private workbook field storage is malformed.`);
      const privateFields = missing(priorFields, intakeFields);
      if (Object.keys(privateFields).length) {
        write(privateDoc.ref, privateDoc.exists, {
          ...(privateDoc.exists ? {} : { uid, role }),
          v2: { fields: privateFields }
        });
      }
      if (role === 'mentee') {
        const profileFields = { ...legacyNames, cohort: effectiveCohort };
        write(db.doc(`mentees/${uid}`), legacyProfile, legacyProfile
          ? missing(legacyProfile.data(), { email, ...profileFields })
          : { email, status: 'active', ...present(profileFields),
            ...(commit ? { createdAt: Timestamp.fromDate(new Date(account.metadata.creationTime)) } : {}) });
      } else {
        write(db.doc(`mentorBindings/${mentorKey}`), binding, binding ? {} : { uid });
        write(db.doc(`adminMentors/${mentorKey}`), directoryDoc, directoryDoc
          ? missing(directoryDoc.data(), { mentorFullName: [firstName, ...lastNames].join(' ') })
          : { mentorEmail: email, ...present({ mentorFullName: [firstName, ...lastNames].join(' ') }) });
      }
    }

    for (const { person, relationship, incoming } of matchSets) {
      if (person.role !== 'mentee' || !incoming.length) continue;
      const { uid, legacyProfile, label } = person;
      const [legacyMatches, uidMatches, assignments] = relationship;
      const existing = [...new Map([...legacyMatches.docs, ...uidMatches.docs].map(doc => [doc.id, doc])).values()];
      requireState(existing.every(doc => doc.get('menteeId') === uid
        && (doc.get('menteeUid') === undefined || doc.get('menteeUid') === uid)), `${label}: conflicting match ownership.`);
      const existingByKey = indexBy(existing, doc => doc.get('mentorKey'));
      requireState([...existingByKey.values()].every(docs => docs.length === 1)
        && existing.every(doc => typeof doc.get('mentorKey') === 'string' && doc.get('mentorKey')),
      `${label}: ambiguous existing match pair.`);
      const protectedSet = !assignments.empty || selectionFields.some(field => legacyProfile?.get(field) !== undefined)
        || existing.some(doc => doc.get('decision') === 'selected');
      if (protectedSet) counts.protectedMentees++;
      const retainedKeys = new Set();
      for (const row of incoming) {
        const mentor = people.get(row.mentorEmail);
        const { mentorKey, uid: mentorUid } = mentor;
        const stored = existingByKey.get(mentorKey)?.[0];
        if (protectedSet && !stored) continue;
        retainedKeys.add(mentorKey);
        requireState(!stored || stored.get('mentorUid') === undefined || stored.get('mentorUid') === mentorUid,
          `Matches row ${row.row}: stored mentor UID conflicts with Auth.`);
        const ref = stored?.ref ?? db.doc(`matches/${digest(JSON.stringify([uid, mentorKey]))}`);
        if (!protectedSet) {
          const mentorName = mentor.directoryDoc?.get('mentorFullName') || mentor.name || mentor.account?.displayName || '';
          const data = { menteeId: uid, menteeUid: uid, mentorKey, mentorUid, rank: row.rank, matchScore: row.matchScore };
          for (const [key, field] of [['reasons', 'menteeReasons'], ['matchedAreas', 'matchedAreas']]) {
            const values = localized(row, field);
            const prior = stored?.get(key);
            // Legacy unlocalized arrays apply to both languages.
            const baseline = Array.isArray(prior) ? { en: prior, he: prior } : prior;
            if (Object.keys(values).length || !stored) data[key] = { ...baseline, ...values };
          }
          if (!stored) {
            requireState(!(await tx.get(ref)).exists, `Matches row ${row.row}: deterministic match ID collision.`);
            write(ref, false, { ...data, mentorDisplayName: mentorName.trim().split(/\s+/)[0],
              mentorBio: {}, mentorProfessionalBackground: {}, mentorInterests: {},
              decision: 'pending', generatedAt: timestampForNew(row, workbook, offset) });
            counts.newMatches++;
          } else {
            const changed = Object.fromEntries(Object.entries(data)
              .filter(([field, value]) => !isDeepStrictEqual(stored.get(field), value)));
            write(ref, stored, changed);
            if (Object.keys(changed).length) counts.updatedMatches++;
          }
        }
        const reasons = localized(row, 'mentorReasons');
        if (Object.keys(reasons).length) {
          const privateRef = db.doc(`privateIntake/${mentorUid}/matchReasons/${ref.id}`);
          const snapshot = await tx.get(privateRef);
          requireState(!snapshot.exists || (snapshot.get('mentorUid') === mentorUid
            && snapshot.get('menteeUid') === uid && snapshot.get('matchId') === ref.id),
          `Matches row ${row.row}: conflicting private explanation owner.`);
          const fields = missing(snapshot.get('reasons'), reasons);
          if (Object.keys(fields).length) {
            write(privateRef, snapshot.exists, { mentorUid, menteeUid: uid, matchId: ref.id, reasons: fields });
            counts.privateReasons++;
          }
        }
      }
      if (!protectedSet) {
        for (const doc of existing.filter(doc => !retainedKeys.has(doc.get('mentorKey')))) {
          writes.push({ ref: doc.ref, remove: true });
          counts.removedMatches++;
        }
      }
    }

    requireState(writes.length <= 450, 'Workbook exceeds the atomic Firestore write limit. Split by mentee with their referenced mentors.');
    if (commit) {
      for (const { ref, existing, fields, remove } of writes) {
        if (remove) tx.delete(ref);
        else if (existing) tx.set(ref, fields, { merge: true });
        else tx.create(ref, fields);
      }
    }
    return { ...counts, firestoreWrites: writes.length };
  }, { readOnly: !commit });
}

export async function runImportV2({ input, secret, auth, db, output, dryRun = false, newMatchOffset }) {
  const workbook = readMigrationWorkbook(readFileSync(input));
  const summary = { dryRun, rows: Object.fromEntries(Object.entries(workbook.rows).map(([sheet, rows]) => [sheet, rows.length])),
    errors: workbook.errors };
  if (summary.errors.length || (dryRun && !auth && !db)) return summary;
  requireState(auth && db && secret, 'Connected imports require Auth, Firestore and MENTOR_KEY_SECRET.');
  requireState(!newMatchOffset || /^[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00)$/.test(newMatchOffset),
    'Use a verified new-match offset in ±HH:MM format.');
  const participants = participantRows(workbook.rows);
  const reservations = new Map();
  const reservationName = email => `pending-v2-${digest(email)}.json`;
  const accounts = await listAccounts(auth);
  const byEmail = indexBy(accounts, account => emailKey(account.email));
  const review = await inspectOrWrite(db, workbook, participants, accounts, reservations, secret, newMatchOffset, false);
  if (dryRun) return { ...summary, ...review };

  ensurePrivateDirectory(output);
  for (const person of participants) {
    const file = path.join(output, reservationName(person.email));
    try {
      const stat = lstatSync(file);
      requireState(stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077), 'Unsafe credential reservation.');
      const pending = JSON.parse(readFileSync(file, 'utf8'));
      validateProvisioningReservation(pending, person.email);
      requireState(/^[0-9a-f-]{36}$/.test(pending.uid), 'Invalid credential reservation UID.');
      reservations.set(person.email, pending);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (!byEmail.has(person.email)) reservations.set(person.email,
        reserveProvisioning({ ...person, cohort: person.row.cohort }, file));
    }
  }
  await inspectOrWrite(db, workbook, participants, accounts, reservations, secret, newMatchOffset, false);
  let createdUsers = 0;
  for (const [email, reservation] of reservations) {
    const result = await provisionAccount(auth, reservation, path.join(output, reservationName(email)),
      { reservedUid: reservation.uid });
    createdUsers += Number(result.created);
  }
  const currentAccounts = await listAccounts(auth);
  const currentByEmail = indexBy(currentAccounts, account => emailKey(account.email));
  for (const { email } of participants) {
    const expected = reservations.get(email)?.uid ?? byEmail.get(email)?.[0]?.uid;
    const current = currentByEmail.get(email) ?? [];
    requireState(current.length === 1 && current[0].uid === expected, 'Participant Auth identity changed during import.');
  }
  const committed = await inspectOrWrite(db, workbook, participants, currentAccounts, reservations, secret, newMatchOffset, true);
  const candidates = [...reservations].map(([email, reservation]) => ({ pending: reservationName(email), uid: reservation.uid }));
  const credentialsFiles = candidates.length ? [...exportCredentials(output, candidates)] : [];
  return { ...summary, ...committed, createdUsers, credentialsFiles };
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    'dry-run': { type: 'boolean' }, live: { type: 'boolean' }, 'new-match-offset': { type: 'string' }
  } });
  requireState(positionals.length === 1, 'Usage: npm run import-v2 -- workbook.xlsx [--dry-run] [--live] [--new-match-offset=+HH:MM]');
  const dryRun = Boolean(values['dry-run']);
  const options = { input: positionals[0], dryRun, secret: process.env.MENTOR_KEY_SECRET,
    newMatchOffset: values['new-match-offset'] };
  let app;
  try {
    if (!dryRun || values.live || process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIRESTORE_EMULATOR_HOST) {
      const firebase = initializeScriptFirebase({ live: values.live, requireFirestore: true, demoProject: 'demo-mentor-import' });
      app = firebase.app;
      Object.assign(options, { auth: getAuth(app), db: getFirestore(app),
        output: path.join(privatePath, `import-v2-${firebase.target}`) });
    }
    const summary = await runImportV2(options);
    console.log(JSON.stringify(summary, null, 2));
    if (summary.errors.length) process.exitCode = 1;
  } finally {
    if (app) await deleteApp(app);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.code ?? error.message);
    process.exitCode = 1;
  });
}
