import fs from 'node:fs';
import path from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import XLSX from 'xlsx';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';

import {
  csvCell, digest, ensurePrivateDirectory, findUser, generatePassword, initializeScriptFirebase,
  normalizeEmail, privatePath, readAttempt, removeAttempt, syncDirectory, writeExclusive, writeOnce
} from './firebase-script-utils.mjs';

const requiredColumns = [
  'menteeEmail',
  'rank',
  'matchScore',
  'mentorEmail',
  'mentorName',
  'mentorBioEn',
  'mentorBioHe',
  'mentorProfessionalBackgroundEn',
  'mentorProfessionalBackgroundHe',
  'mentorInterestsEn',
  'mentorInterestsHe',
  'reasonsEn',
  'reasonsHe',
  'matchedAreasEn',
  'matchedAreasHe',
  'decision',
  'generatedAt'
];

function parseRequiredJsonArray(value, fieldName) {
  if (Array.isArray(value)) {
    return value.map((item, index) => {
      if (typeof item !== 'string' || !item.trim()) {
        throw new Error(
          `Invalid item at index ${index} in field "${fieldName}". Expected a non-empty string.`
        );
      }

      return item.trim();
    });
  }

  if (value === null || value === undefined || !String(value).trim()) {
    throw new Error(`Missing required JSON array in field "${fieldName}".`);
  }

  try {
    const parsed = JSON.parse(String(value));

    if (!Array.isArray(parsed)) {
      throw new Error('Value is not an array');
    }

    return parseRequiredJsonArray(parsed, fieldName);
  } catch {
    throw new Error(
      `Invalid JSON array in field "${fieldName}".`
    );
  }
}

function timestamp(value, date1904) {
  if (typeof value === 'number') {
    const parts = XLSX.SSF.parse_date_code(value, { date1904 });
    if (!parts || !parts.y || !parts.m || !parts.d) throw new Error('Invalid generatedAt');
    value = new Date(Date.UTC(parts.y, parts.m - 1, parts.d, parts.H, parts.M, parts.S));
  }
  if (typeof value === 'string' && value.trim()) value = new Date(value);
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new Error('Invalid generatedAt');
  }
  return Timestamp.fromDate(value);
}

function readWorkbook(input, secret) {
  const workbook = XLSX.readFile(input);
  const result = { groups: new Map(), errors: [], duplicates: 0 };
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    const [headers] = XLSX.utils.sheet_to_json(sheet, { header: 1 });
    if (!headers) continue;
    const prefix = workbook.SheetNames.length > 1 ? `Sheet "${name}", ` : '';
    readWorksheet(sheet, headers, workbook.Workbook?.WBProps?.date1904, secret, prefix, result);
  }
  if (!result.groups.size && !result.errors.length) {
    result.errors.push('The workbook contains no match rows');
  }
  return result;
}

function readWorksheet(sheet, headers, date1904, secret, prefix, result) {
  const { groups, errors } = result;
  const missing = requiredColumns.filter(column => !headers.includes(column));
  const duplicateHeaders = new Set(headers).size !== headers.length;
  if (missing.length) errors.push(`${prefix}Missing columns: ${missing.join(', ')}`);
  if (duplicateHeaders) errors.push(`${prefix}Duplicate column headers`);
  if (missing.length || duplicateHeaders) return;
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  for (const row of rows) {
    const line = `${prefix}Row ${row.__rowNum__ + 1}`;
    try {
      const email = normalizeEmail(row.menteeEmail, 'menteeEmail');
      const mentorEmail = normalizeEmail(row.mentorEmail, 'mentorEmail');
      const mentorKey = `m_${createHmac('sha256', secret).update(mentorEmail).digest('hex')}`;
      const rank = Number(row.rank);
      const matchScore = Number(row.matchScore);
      if (!Number.isInteger(rank) || rank < 1 || rank > 5) throw new Error('Invalid rank');
      if (!String(row.matchScore).trim() || !Number.isFinite(matchScore) ||
          matchScore < 0 || matchScore > 100) throw new Error('Invalid matchScore');
      const required = field => {
        const value = String(row[field]).trim();
        if (!value) throw new Error(`Missing ${field}`);
        return value;
      };
      const localized = (field, parse) => ({
        en: parse(`${field}En`),
        he: parse(`${field}He`)
      });
      const array = field => parseRequiredJsonArray(row[field], field);
      const mentorFullName = required('mentorName');
      const decision = String(row.decision || 'pending').trim();
      if (!['pending', 'liked', 'passed'].includes(decision)) {
        throw new Error('Invalid decision for a new match');
      }
      const match = {
        mentorKey, rank, matchScore, decision,
        mentorDisplayName: mentorFullName.split(/\s+/)[0],
        mentorBio: localized('mentorBio', required),
        mentorProfessionalBackground: localized('mentorProfessionalBackground', required),
        mentorInterests: localized('mentorInterests', array),
        reasons: localized('reasons', array),
        matchedAreas: localized('matchedAreas', array),
        generatedAt: timestamp(row.generatedAt, date1904)
      };
      const name = String(row.menteeName ?? '').trim().replace(/\s+/g, ' ');
      const cohort = String(row.cohort ?? '').trim();
      let group = groups.get(email);
      if (!group) {
        group = { email, name, cohort, rows: new Map(), line };
        groups.set(email, group);
      }
      for (const [field, value] of Object.entries({ name, cohort })) {
        if (value && group[field] && group[field] !== value) {
          throw new Error(`Conflicting mentee ${field} (first seen at ${group.line})`);
        }
        group[field] ||= value;
      }
      const candidate = { match, mentor: { mentorFullName, mentorEmail } };
      const prior = group.rows.get(mentorKey);
      if (prior) {
        if (JSON.stringify(prior.candidate) !== JSON.stringify(candidate)) {
          throw new Error(`Conflicting match for the same mentor (see ${prior.line})`);
        }
        result.duplicates++;
        continue;
      }
      const sameRank = [...group.rows.values()].find(entry => entry.candidate.match.rank === rank);
      if (sameRank) throw new Error(`Conflicting rank (see ${sameRank.line})`);
      group.rows.set(mentorKey, { line, candidate });
    } catch (error) {
      errors.push(`${line}: ${error.message}`);
    }
  }
}

async function provision(auth, group, file) {
  let user = await findUser(auth, group.email);
  let attempt = readAttempt(file);
  let created = false;
  if (!user) {
    if (!attempt) {
      const proposed = {
        uid: randomUUID(), name: group.name, email: group.email,
        cohort: group.cohort, password: generatePassword()
      };
      try {
        writeExclusive(file, JSON.stringify(proposed));
        attempt = proposed;
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        attempt = readAttempt(file);
        if (!attempt) {
          user = await findUser(auth, group.email);
          if (user) return { user, created };
          throw error;
        }
      }
    }
    try {
      user = await auth.createUser({
        uid: attempt.uid, email: group.email, password: attempt.password,
        ...(attempt.name ? { displayName: attempt.name } : {})
      });
      created = true;
    } catch (error) {
      // A lost response or a concurrent importer may have completed creation.
      user = await findUser(auth, group.email);
      if (!user) throw error;
    }
  }
  if (attempt && user.uid !== attempt.uid) {
    removeAttempt(file);
    attempt = undefined;
  }
  return { user, created, attempt };
}

const selectionFields = ['selectedMatchId', 'selectedMentorKey', 'selectedMentorRank', 'selectedAt'];

function matchChanges(count = 0) {
  return {
    replacedMentees: count, replacedMatches: count, deletedMatches: count, addedMatches: count,
    existingMatches: count, resetSelections: count, resetAssignments: count
  };
}

async function importMentee(db, group, user, dryRun) {
  const uid = user.uid;
  const userRef = db.doc(`users/${uid}`);
  const menteeRef = db.doc(`mentees/${uid}`);
  const matches = db.collection('matches');
  return db.runTransaction(async transaction => {
    const [role, mentee, existing, assignments] = await Promise.all([
      transaction.get(userRef), transaction.get(menteeRef),
      transaction.get(matches.where('menteeId', '==', uid)),
      transaction.get(db.collection('mentorAssignments').where('menteeUid', '==', uid))
    ]);
    const changes = matchChanges();
    const conflicts = [];
    const storedCohort = mentee.get('cohort');
    if (group.cohort && storedCohort !== undefined && storedCohort !== group.cohort) {
      conflicts.push('Existing cohort differs from workbook');
    }
    if (role.exists && role.get('role') !== 'mentee') {
      conflicts.push('Existing role is not mentee');
      return { changes, conflicts };
    }

    const existingById = new Map(existing.docs.map(doc => [doc.id, doc]));
    const incoming = [...group.rows.values()].map(({ candidate: { match, mentor } }) => {
      const ref = matches.doc(digest(JSON.stringify([uid, match.mentorKey])));
      const stored = existingById.get(ref.id);
      existingById.delete(ref.id);
      return { ref, stored, data: { ...match, menteeId: uid }, mentor };
    });
    const mentorDocs = await transaction.getAll(
      ...incoming.map(({ data }) => db.doc(`adminMentors/${data.mentorKey}`))
    );
    const clearedFields = selectionFields.filter(field => mentee.get(field) !== undefined);
    changes.resetSelections = Number(clearedFields.length > 0);
    changes.resetAssignments = assignments.size;
    changes.deletedMatches = existingById.size;

    if (!dryRun) {
      if (!role.exists) transaction.create(userRef, { email: group.email, role: 'mentee' });
      if (!mentee.exists) {
        const [firstName = '', ...lastNames] = (user.displayName || group.name).trim().split(/\s+/);
        transaction.create(menteeRef, {
          email: group.email, firstName, lastName: lastNames.join(' '), status: 'active',
          createdAt: Timestamp.fromDate(new Date(user.metadata.creationTime)),
          ...(group.cohort ? { cohort: group.cohort } : {})
        });
      } else if (clearedFields.length) {
        transaction.update(menteeRef, Object.fromEntries(
          clearedFields.map(field => [field, FieldValue.delete()])
        ));
      }
      for (const doc of assignments.docs) transaction.delete(doc.ref);
      for (const doc of existingById.values()) transaction.delete(doc.ref);
    }

    for (const [index, { ref, stored, data, mentor }] of incoming.entries()) {
      const mentorDoc = mentorDocs[index];
      if (!dryRun && !mentorDoc.exists) transaction.create(mentorDoc.ref, mentor);
      if (!stored) {
        changes.addedMatches++;
        if (!dryRun) transaction.create(ref, data);
      } else if (!isDeepStrictEqual(stored.data(), data)) {
        changes.replacedMatches++;
        if (!dryRun) transaction.set(ref, data);
      } else {
        changes.existingMatches++;
      }
    }
    changes.replacedMentees = Number(existing.size > 0 &&
      (changes.deletedMatches + changes.replacedMatches + changes.addedMatches > 0));
    return { changes, conflicts };
  }, { readOnly: dryRun });
}

function* exportCredentials(output, candidates) {
  // The manifest fixes a batch's candidates before any UID is claimed. A retry
  // can finish the same batch and publish the same filename after interruption.
  const batch = randomUUID();
  const manifestPath = id => path.join(output, `export-${id}.json`);
  const claimPath = uid => path.join(output, `export-owner-${digest(uid)}.json`);
  writeExclusive(manifestPath(batch), JSON.stringify(candidates));

  const batches = new Set([batch]);
  for (const id of batches) {
    const manifest = readAttempt(manifestPath(id));
    if (!manifest) continue;
    const owned = [];
    for (const candidate of manifest) {
      const claim = claimPath(candidate.uid);
      writeOnce(claim, JSON.stringify(id));
      const owner = readAttempt(claim);
      if (owner === id) owned.push(candidate);
      else batches.add(owner);
    }

    if (owned.length) {
      const csvPath = path.join(output, `credentials-${id}.csv`);
      if (!fs.existsSync(csvPath)) {
        const attempts = owned.map(({ pending }) => readAttempt(path.join(output, pending)));
        if (attempts.every((attempt, index) => attempt?.uid === owned[index].uid)) {
          const rows = attempts.map(attempt =>
            [attempt.name, attempt.email, attempt.password, attempt.cohort].map(csvCell).join(',')
          );
          if (writeOnce(csvPath, ['name,email,password,cohort', ...rows, ''].join('\r\n'))) {
            yield csvPath;
          }
        } else if (!fs.existsSync(csvPath) && fs.existsSync(manifestPath(id))) {
          throw new Error('Pending credentials are missing from an unfinished export');
        }
      }
      // A competing process may have published this CSV. Ensure its directory
      // entry is durable before either process removes the recovery records.
      syncDirectory(output);
      for (const { uid, pending } of owned) {
        const file = path.join(output, pending);
        if (readAttempt(file)?.uid === uid) removeAttempt(file);
      }
      syncDirectory(output);
    }
    removeAttempt(manifestPath(id));
  }
}

export async function runImport({ input, secret, auth, db, output, dryRun = false }) {
  const { groups, errors, duplicates } = readWorkbook(input, secret);
  const offline = dryRun && (!auth || !db);
  const initialCount = offline ? null : 0;
  const summary = {
    dryRun, offline, mentees: groups.size, duplicates,
    incomingMatches: [...groups.values()].reduce((count, group) => count + group.rows.size, 0),
    createdUsers: initialCount, existingUsers: initialCount, recoveredCredentials: 0,
    ...matchChanges(initialCount), conflicts: [], errors
  };
  if (offline || errors.length) return summary;

  if (!dryRun) ensurePrivateDirectory(output);
  const credentials = [];
  for (const group of groups.values()) {
    let stage = dryRun ? 'Auth lookup' : 'Auth provisioning';
    try {
      let user;
      if (dryRun) {
        user = await findUser(auth, group.email);
        if (!user) {
          summary.createdUsers++;
          summary.addedMatches += group.rows.size;
          continue;
        }
        summary.existingUsers++;
      } else {
        const pending = `pending-${digest(group.email)}.json`;
        const provisioned = await provision(auth, group, path.join(output, pending));
        user = provisioned.user;
        if (provisioned.created) summary.createdUsers++;
        else summary.existingUsers++;
        if (provisioned.attempt) {
          credentials.push({ pending, uid: user.uid });
          if (!provisioned.created) summary.recoveredCredentials++;
        }
      }
      stage = dryRun ? 'Firestore preview' : 'Firestore import';
      const { changes, conflicts } = await importMentee(db, group, user, dryRun);
      for (const [key, count] of Object.entries(changes)) summary[key] += count;
      summary.conflicts.push(...conflicts.map(message => ({ email: group.email, message })));
    } catch (error) {
      summary.errors.push({ email: group.email, stage, code: error.code ?? 'unknown' });
    }
  }
  if (credentials.length) {
    const files = [];
    try {
      for (const file of exportCredentials(output, credentials)) files.push(file);
    } catch (error) {
      summary.errors.push({ stage: 'Credentials export', code: error.code ?? 'unknown' });
    }
    if (files.length) summary.credentialsFile = files[0];
    if (files.length > 1) summary.credentialsFiles = files;
  }
  return summary;
}

async function main() {
  const args = process.argv.slice(2);
  const files = args.filter(arg => !arg.startsWith('--'));
  const dryRun = args.includes('--dry-run');
  const live = args.includes('--live');
  const secret = process.env.MENTOR_KEY_SECRET;
  if (files.length !== 1 || args.some(arg => arg.startsWith('--') && !['--dry-run', '--live'].includes(arg))) {
    throw new Error('Usage: npm run import-matches -- <workbook.xlsx> [--dry-run] [--live]');
  }
  if (!secret) throw new Error('MENTOR_KEY_SECRET is required');
  const options = { input: files[0], secret, dryRun };
  const connected = !dryRun || live ||
    process.env.FIREBASE_AUTH_EMULATOR_HOST || process.env.FIRESTORE_EMULATOR_HOST;
  let app;
  try {
    if (connected) {
      const firebase = initializeScriptFirebase({ live, requireFirestore: true, demoProject: 'demo-mentor-import' });
      app = firebase.app;
      const { target } = firebase;
      Object.assign(options, {
        auth: getAuth(app), db: getFirestore(app), output: path.join(privatePath, `import-${target}`)
      });
    }
    const summary = await runImport(options);
    console.log(JSON.stringify(summary, null, 2));
    if (summary.errors.length || summary.conflicts.length) process.exitCode = 1;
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
