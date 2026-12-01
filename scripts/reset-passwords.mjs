import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { rotatePassword } from './password-reset-session.mjs';
import {
  csvCell, digest, ensurePrivateDirectory, findUser, generatePassword, initializeScriptFirebase,
  normalizeEmail, privatePath, readAttempt, removeAttempt, syncDirectory, writeOnce
} from './firebase-script-utils.mjs';

function readCredentials(source) {
  const rows = [];
  let row = [];
  let delimiter;
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|[\r\n]|$)/gy;
  while (field.lastIndex < source.length || delimiter === ',') {
    const match = field.exec(source);
    if (!match) throw new Error('Invalid CSV quoting or field separator');
    row.push(match[1]?.replaceAll('""', '"') ?? match[2]);
    delimiter = match[3];
    if (delimiter !== ',') {
      if (row.some(value => value.trim())) rows.push(row);
      row = [];
    }
  }

  const headers = (rows.shift() ?? []).map(value => value.trim().toLowerCase());
  if (headers.includes('') || new Set(headers).size !== headers.length || !headers.includes('email')) {
    throw new Error('CSV must have a unique email header and no blank or repeated headers');
  }
  const emailColumn = headers.indexOf('email');
  const nameColumn = headers.indexOf('name');
  const cohortColumn = headers.indexOf('cohort');
  const contacts = new Map();
  const errors = [];
  let duplicates = 0;
  for (const [index, values] of rows.entries()) {
    try {
      if (values.length !== headers.length) throw new Error('Wrong number of columns');
      const rawEmail = values[emailColumn].trim();
      if (/^'[=+\-@]/.test(rawEmail)) throw new Error('Enter the exact email without a spreadsheet escape prefix');
      const email = normalizeEmail(rawEmail, 'email');
      if (contacts.has(email)) {
        duplicates++;
        continue;
      }
      const name = values[nameColumn]?.replace(/^'(?=[=+\-@\t\r\n])/, '') ?? '';
      const cohort = values[cohortColumn]?.replace(/^'(?=[=+\-@\t\r\n])/, '') ?? '';
      contacts.set(email, { email, name, cohort });
    } catch (error) {
      errors.push({ row: index + 2, message: error.message });
    }
  }
  if (!contacts.size && !errors.length) errors.push({ message: 'CSV contains no target emails' });
  return { contacts, duplicates, errors };
}

function errorCode(error) {
  return typeof error?.code === 'string' && /^[a-z0-9/_-]+$/i.test(error.code)
    ? error.code
    : 'unknown';
}

export async function runPasswordReset({ input, auth, db, output, dryRun = false }) {
  const summary = { dryRun, targets: 0, duplicates: 0, verifiedUsers: 0, resetUsers: 0, alreadyReset: 0, errors: [] };
  let source;
  let parsed;
  try {
    source = fs.readFileSync(input);
    const csv = new TextDecoder('utf-8', { fatal: true }).decode(source);
    if (csv.includes('\0')) throw new Error('Invalid CSV text');
    parsed = readCredentials(csv);
  } catch (error) {
    const message = error.code ? 'Could not read a UTF-8 credentials CSV' : error.message;
    summary.errors.push({ stage: 'CSV validation', message });
    return summary;
  }
  const { contacts, duplicates, errors } = parsed;
  Object.assign(summary, { targets: contacts.size, duplicates, errors });
  if (errors.length) return summary;
  if (!auth && dryRun) return { ...summary, offline: true };

  const verified = [];
  for (const contact of contacts.values()) {
    try {
      const user = await findUser(auth, contact.email);
      if (user) verified.push({ ...contact, uid: user.uid });
      else errors.push({ email: contact.email, stage: 'Auth preflight', code: 'auth/user-not-found' });
    } catch (error) {
      errors.push({ email: contact.email, stage: 'Auth preflight', code: errorCode(error) });
    }
  }
  summary.verifiedUsers = verified.length;
  if (errors.length || dryRun) return summary;

  if (!db) {
    errors.push({ stage: 'Reset preflight', code: 'firestore-required' });
    return summary;
  }

  const batchDigest = digest(source);
  const legacyDirectory = path.join(output, batchDigest);
  if (fs.existsSync(path.join(legacyDirectory, 'complete.json'))) {
    return { ...summary, completed: true, alreadyReset: verified.length, legacyBatch: true };
  }
  if (fs.existsSync(path.join(legacyDirectory, 'pending.json'))) {
    errors.push({ stage: 'Reset preflight', code: 'legacy-batch-pending' });
    return summary;
  }

  const directory = path.join(output, `setup-${batchDigest}`);
  const planPath = path.join(directory, 'pending.json');
  const csvPath = path.join(directory, 'credentials.csv');
  const completed = path.join(directory, 'complete.json');
  const lockPath = path.join(directory, 'in-progress.lock');
  let locked = false;
  try {
    ensurePrivateDirectory(output);
    ensurePrivateDirectory(directory);
    syncDirectory(path.dirname(output));
    syncDirectory(output);
    locked = writeOnce(lockPath, 'true');
    if (!locked) {
      errors.push({ stage: 'Local recovery or export', code: 'reset-batch-locked' });
      return summary;
    }

    if (!fs.existsSync(completed)) {
      let plan = readAttempt(planPath);
      if (!plan) {
        const proposed = verified.map(user => ({ ...user, password: generatePassword(), resetId: randomUUID() }));
        writeOnce(planPath, JSON.stringify(proposed));
        plan = readAttempt(planPath);
      }
      if (!fs.existsSync(completed)) {
        const savedByEmail = new Map((plan ?? []).map(user => [user.email, user]));
        for (const { email, uid } of verified) {
          if (savedByEmail.get(email)?.uid !== uid) {
            errors.push({ email, stage: 'Recovery preflight', code: 'auth/uid-changed' });
          }
        }
        if (errors.length) return summary;

        const selected = verified.map(({ email }) => savedByEmail.get(email));
        for (const { uid, email, password, resetId } of selected) {
          const successPath = path.join(directory, `reset-${digest(uid)}.json`);
          if (fs.existsSync(completed) || fs.existsSync(successPath)) {
            summary.alreadyReset++;
            continue;
          }
          try {
            const changed = await rotatePassword({ auth, db, uid, resetId, password });
            writeOnce(successPath, 'true');
            if (changed) summary.resetUsers++;
          } catch (error) {
            errors.push({ email, stage: 'Password reset', code: errorCode(error) });
          }
        }
        if (errors.length) return summary;

        const rows = selected.map(({ name, email, cohort, resetId }) =>
          [name, email, cohort, resetId].map(csvCell).join(',')
        );
        if (!fs.existsSync(completed)) {
          writeOnce(csvPath, ['name,email,cohort,reset_id', ...rows, ''].join('\r\n'));
          writeOnce(completed, 'true');
        }
      }
    }

    // The completion record is durable before the password-bearing plan is removed.
    removeAttempt(planPath);
    summary.alreadyReset = verified.length - summary.resetUsers;
    summary.completed = true;
    if (fs.existsSync(csvPath)) summary.credentialsFile = csvPath;
  } catch (error) {
    errors.push({ stage: 'Local recovery or export', code: errorCode(error) });
  } finally {
    if (locked) {
      removeAttempt(lockPath);
      syncDirectory(directory);
    }
  }
  return summary;
}

async function main() {
  let args;
  try {
    args = parseArgs({
      options: { 'dry-run': { type: 'boolean' }, live: { type: 'boolean' } },
      allowPositionals: true
    });
  } catch {
    throw new Error('Usage: node scripts/reset-passwords.mjs <credentials.csv> [--dry-run] [--live]');
  }
  if (args.positionals.length !== 1) {
    throw new Error('Usage: node scripts/reset-passwords.mjs <credentials.csv> [--dry-run] [--live]');
  }
  const dryRun = args.values['dry-run'] ?? false;
  const live = args.values.live ?? false;
  const options = { input: args.positionals[0], dryRun };
  let app;
  try {
    if (live || !dryRun || process.env.FIREBASE_AUTH_EMULATOR_HOST) {
      const firebase = initializeScriptFirebase({ live, requireFirestore: !dryRun, demoProject: 'demo-mentor-reset' });
      app = firebase.app;
      options.auth = getAuth(app);
      if (!dryRun) options.db = getFirestore(app);
      options.output = path.join(privatePath, `reset-${firebase.target}`);
    }
    const result = await runPasswordReset(options);
    console.log(JSON.stringify(result, null, 2));
    if (result.errors.length) process.exitCode = 1;
  } finally {
    if (app) await deleteApp(app);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    const message = error.message;
    const safeMessage = /^(Usage:|Unset both emulator hosts|Credential project does not match|Start (?:both Firebase emulators|the Firebase Auth emulator))/.test(message);
    console.error(safeMessage ? message : `Password reset could not start (${errorCode(error)})`);
    process.exitCode = 1;
  });
}
