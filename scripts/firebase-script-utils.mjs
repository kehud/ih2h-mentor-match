import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { cert, initializeApp } from 'firebase-admin/app';

export const privatePath = fileURLToPath(new URL('../private/', import.meta.url));
const projectConfig = new URL('../.firebaserc', import.meta.url);
const localHost = /^(localhost|127\.0\.0\.1|\[::1\]):\d+$/;

export function initializeScriptFirebase({ live, requireFirestore, demoProject }) {
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
  if (live) {
    if (authHost || firestoreHost) throw new Error('Unset both emulator hosts before using --live');
    const projectId = JSON.parse(fs.readFileSync(projectConfig, 'utf8')).projects.default;
    const credentialPath = process.env.GOOGLE_APPLICATION_CREDENTIALS ||
      path.join(privatePath, 'mentor-mentee-mvp-firebase-adminsdk-fbsvc-8d1faf26c9.json');
    const account = JSON.parse(fs.readFileSync(credentialPath, 'utf8'));
    if (account.project_id !== projectId) throw new Error('Credential project does not match .firebaserc');
    return { app: initializeApp({ credential: cert(account), projectId }), target: projectId };
  }

  const projectId = process.env.GCLOUD_PROJECT || demoProject;
  if (!localHost.test(authHost) || (requireFirestore && !localHost.test(firestoreHost)) ||
      !/^demo-[\w-]+$/.test(projectId)) {
    const services = requireFirestore ? 'both Firebase emulators' : 'the Firebase Auth emulator';
    throw new Error(`Start ${services} using a local demo-* project, or use --dry-run`);
  }
  const endpoint = requireFirestore ? authHost + '/' + firestoreHost : authHost;
  return {
    app: initializeApp({ projectId }),
    target: `${projectId}-emulators-${digest(endpoint).slice(0, 12)}`
  };
}

export function ensurePrivateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid()) {
    throw new Error('Credentials directory must be owned by the current user and have mode 0700');
  }
}

export function normalizeEmail(value, field) {
  const email = String(value ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new Error(`Invalid ${field}`);
  }
  return email;
}

export function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function writeExclusive(file, content) {
  const temp = `${file}.${randomUUID()}.tmp`;
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, content);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.linkSync(temp, file);
    syncDirectory(path.dirname(file));
  } finally {
    fs.unlinkSync(temp);
  }
}

export function syncDirectory(directory) {
  const fd = fs.openSync(directory, 'r');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

export function writeOnce(file, content) {
  try {
    writeExclusive(file, content);
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    syncDirectory(path.dirname(file));
    return false;
  }
}

export function removeAttempt(file) {
  try {
    fs.unlinkSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export function readAttempt(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export async function findUser(auth, email) {
  try {
    return await auth.getUserByEmail(email);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
  }
}

const passwordGroups = [
  'ABCDEFGHJKLMNPQRSTUVWXYZ',
  'abcdefghijkmnpqrstuvwxyz',
  '23456789',
  '!#$%&*?'
];
const passwordAlphabet = passwordGroups.join('');

export function generatePassword() {
  // Reject candidates missing a character class so valid passwords are uniformly random.
  let password;
  do {
    password = Array.from({ length: 24 }, () => passwordAlphabet[randomInt(passwordAlphabet.length)]).join('');
  } while (!passwordGroups.every(group => [...password].some(character => group.includes(character))));
  return password;
}

export function csvCell(value) {
  // Protect spreadsheet readers from formulas in workbook-controlled text.
  const text = /^[=+\-@\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${text.replaceAll('"', '""')}"`;
}
