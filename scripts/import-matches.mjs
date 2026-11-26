import fs from 'node:fs';
import path from 'node:path';
import { createHmac, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import XLSX from 'xlsx';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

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
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const [headers = []] = sheet ? XLSX.utils.sheet_to_json(sheet, { header: 1 }) : [];
  const missing = requiredColumns.filter(column => !headers.includes(column));
  const errors = [];
  const groups = new Map();
  let duplicates = 0;
  if (missing.length) errors.push(`Missing columns: ${missing.join(', ')}`);
  if (new Set(headers).size !== headers.length) errors.push('Duplicate column headers');
  if (errors.length) return { groups, errors, duplicates };
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  if (!rows.length) errors.push('The workbook contains no match rows');
  for (const row of rows) {
    const line = row.__rowNum__ + 1;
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
        generatedAt: timestamp(row.generatedAt, workbook.Workbook?.WBProps?.date1904)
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
          throw new Error(`Conflicting mentee ${field} (first row ${group.line})`);
        }
        group[field] ||= value;
      }
      const candidate = { match, mentor: { mentorFullName, mentorEmail } };
      const prior = group.rows.get(mentorKey);
      if (prior) {
        if (JSON.stringify(prior.candidate) !== JSON.stringify(candidate)) {
          throw new Error(`Conflicting match for the same mentor (row ${prior.line})`);
        }
        duplicates++;
        continue;
      }
      const sameRank = [...group.rows.values()].find(entry => entry.candidate.match.rank === rank);
      if (sameRank) throw new Error(`Conflicting rank (row ${sameRank.line})`);
      group.rows.set(mentorKey, { line, candidate });
    } catch (error) {
      errors.push(`Row ${line}: ${error.message}`);
    }
  }
  return { groups, errors, duplicates };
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

async function importMentee(db, group, user) {
  const uid = user.uid;
  const userRef = db.doc(`users/${uid}`);
  const menteeRef = db.doc(`mentees/${uid}`);
  const matches = db.collection('matches');
  return db.runTransaction(async transaction => {
    const [role, mentee, existing] = await Promise.all([
      transaction.get(userRef), transaction.get(menteeRef),
      transaction.get(matches.where('menteeId', '==', uid))
    ]);
    const conflicts = [];
    const storedCohort = mentee.get('cohort');
    if (group.cohort && storedCohort !== undefined && storedCohort !== group.cohort) {
      conflicts.push('Existing cohort differs from workbook');
    }
    if (role.exists && role.get('role') !== 'mentee') {
      return { added: 0, existing: 0, conflicts: [...conflicts, 'Existing role is not mentee'] };
    }
    const mentorKeys = new Set(existing.docs.map(doc => doc.get('mentorKey')));
    const ranks = new Set(existing.docs.map(doc => doc.get('rank')));
    // Treat a selection reference as occupied even if its match is missing.
    if (mentee.get('selectedMentorKey')) mentorKeys.add(mentee.get('selectedMentorKey'));
    if (mentee.get('selectedMentorRank')) ranks.add(mentee.get('selectedMentorRank'));
    const additions = [];
    let unchanged = 0;
    for (const { candidate } of group.rows.values()) {
      const { match, mentor } = candidate;
      if (mentorKeys.has(match.mentorKey)) {
        unchanged++;
        continue;
      }
      if (ranks.has(match.rank) || existing.size + additions.length >= 5) {
        conflicts.push(`Cannot add rank ${match.rank}: occupied rank or five-match limit`);
        continue;
      }
      additions.push({ match, mentor, ref: db.doc(`adminMentors/${match.mentorKey}`) });
    }
    const mentorDocs = additions.length
      ? await transaction.getAll(...additions.map(addition => addition.ref))
      : [];
    if (!role.exists) transaction.create(userRef, { email: group.email, role: 'mentee' });
    if (!mentee.exists) {
      const [firstName = '', ...lastNames] = (user.displayName || group.name).trim().split(/\s+/);
      transaction.create(menteeRef, {
        email: group.email, firstName, lastName: lastNames.join(' '), status: 'active',
        createdAt: Timestamp.fromDate(new Date(user.metadata.creationTime)),
        ...(group.cohort ? { cohort: group.cohort } : {})
      });
    } else if (group.cohort && storedCohort === undefined) {
      transaction.update(menteeRef, { cohort: group.cohort });
    }
    for (const [index, { match, mentor, ref }] of additions.entries()) {
      if (!mentorDocs[index].exists) transaction.create(ref, mentor);
      const id = digest(JSON.stringify([uid, match.mentorKey]));
      transaction.create(matches.doc(id), { ...match, menteeId: uid });
    }
    return { added: additions.length, existing: unchanged, conflicts };
  });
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
  const summary = {
    dryRun, mentees: groups.size, duplicates, createdUsers: 0, existingUsers: 0,
    recoveredCredentials: 0, addedMatches: 0, existingMatches: 0, conflicts: [], errors
  };
  if (dryRun || errors.length) return summary;

  ensurePrivateDirectory(output);
  const credentials = [];
  for (const group of groups.values()) {
    const file = path.join(output, `pending-${digest(group.email)}.json`);
    let stage = 'Auth provisioning';
    try {
      const { user, created, attempt } = await provision(auth, group, file);
      if (created) summary.createdUsers++;
      else summary.existingUsers++;
      if (attempt) {
        credentials.push({ pending: path.basename(file), uid: attempt.uid });
        if (!created) summary.recoveredCredentials++;
      }
      stage = 'Firestore import';
      const result = await importMentee(db, group, user);
      summary.addedMatches += result.added;
      summary.existingMatches += result.existing;
      summary.conflicts.push(...result.conflicts.map(message => ({ email: group.email, message })));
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
    throw new Error('Usage: npm run import-matches -- <workbook.xlsx> [--dry-run | --live]');
  }
  if (!secret) throw new Error('MENTOR_KEY_SECRET is required');
  const options = { input: files[0], secret, dryRun };
  let app;
  try {
    if (!dryRun) {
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
