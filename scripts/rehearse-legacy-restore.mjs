import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { deleteApp } from 'firebase-admin/app';
import { FieldValue, GeoPoint, Timestamp, getFirestore } from 'firebase-admin/firestore';
import { digest, initializeScriptFirebase } from './firebase-script-utils.mjs';
import { encode } from './migration-recovery.mjs';

const rehearsalProject = 'demo-legacy-restore';
const { values } = parseArgs({ options: {
  emulator: { type: 'boolean' }, backup: { type: 'string' }, 'historical-mentors': { type: 'boolean' }
} });
function requireState(condition, message) {
  if (!condition) throw new Error(message);
}
requireState(values.emulator && values.backup,
  'Usage: node scripts/rehearse-legacy-restore.mjs --emulator --backup BACKUP_DIRECTORY');
requireState(!process.env.GCLOUD_PROJECT || process.env.GCLOUD_PROJECT === rehearsalProject,
  'Use only the dedicated demo-legacy-restore emulator project.');

function privateFile(name) {
  const file = path.join(values.backup, name);
  const stat = lstatSync(file);
  requireState(stat.isFile() && stat.uid === process.getuid() && !(stat.mode & 0o077),
    'Use owner-only backup files.');
  return readFileSync(file);
}
const manifest = JSON.parse(privateFile('manifest.json'));
requireState(manifest.version === 1 && manifest.database === '(default)'
  && typeof manifest.project === 'string' && Boolean(manifest.finishedAt), 'Unsupported or incomplete backup.');
function backupFile(name) {
  const bytes = privateFile(name);
  requireState(digest(bytes) === manifest.checksums?.[name], 'Backup checksum mismatch.');
  return JSON.parse(bytes);
}
const { documents } = backupFile('firestore.json');
const accounts = backupFile('auth-metadata.json');
requireState(documents.length === manifest.documents && accounts.length === manifest.accounts
  && new Set(documents.map(record => record.path)).size === documents.length
  && new Set(accounts.map(account => account.uid)).size === accounts.length, 'Backup counts do not reconcile.');
const records = documents.filter(record => values['historical-mentors']
  ? record.path.startsWith('mentors/') || (/^matches\/[^/]+$/.test(record.path)
    && ['menteeId', 'mentorId'].some(field => Object.hasOwn(record.data.fields, field)))
  : /^(mentees|mentorBindings)\//.test(record.path));
requireState(records.length > 0 && records.length <= 400, 'The selected restore must contain 1–400 documents.');

function decode(db, encoded) {
  if (encoded === null || typeof encoded === 'string' || typeof encoded === 'boolean') return encoded;
  if (Array.isArray(encoded)) return encoded.map(value => decode(db, value));
  switch (encoded.type) {
    case 'map': return Object.fromEntries(Object.entries(encoded.fields).map(([key, value]) => [key, decode(db, value)]));
    case 'integer': return BigInt(encoded.value);
    case 'double': return Number(encoded.value);
    case 'timestamp': return new Timestamp(encoded.seconds, encoded.nanoseconds);
    case 'geoPoint': return new GeoPoint(encoded.latitude, encoded.longitude);
    case 'reference': return db.doc(encoded.path);
    case 'vector': return FieldValue.vector(encoded.values.map(value => decode(db, value)));
    case 'bytes': return Buffer.from(encoded.base64, 'base64');
    case 'array': return encoded.values.map(value => decode(db, value));
    default: throw new Error('Unsupported archived Firestore value.');
  }
}

const { app } = initializeScriptFirebase({ live: false, requireFirestore: true, demoProject: rehearsalProject });
try {
  requireState(app.options.projectId === rehearsalProject, 'Unexpected emulator project.');
  const db = getFirestore(app);
  db.settings({ useBigInt: true });
  requireState(!(await db.listCollections()).length, 'Use a fresh emulator without imported data.');
  const restored = records.map(record => {
    const ref = db.doc(record.path);
    const data = decode(db, record.data);
    requireState(record.data.type === 'map' && isDeepStrictEqual(encode(data), record.data),
      'An archived document cannot be represented exactly.');
    return { ref, data, expected: record.data };
  });
  const batch = db.batch();
  for (const { ref, data } of restored) batch.create(ref, data);
  await batch.commit();
  for (let start = 0; start < restored.length; start += 100) {
    const group = restored.slice(start, start + 100);
    const snapshots = await db.getAll(...group.map(record => record.ref));
    requireState(snapshots.every((doc, index) => doc.exists && doc.ref.path === group[index].ref.path
      && isDeepStrictEqual(encode(doc.data()), group[index].expected)), 'Restored documents differ from the archive.');
  }
  console.log(JSON.stringify({ restored: restored.length, verified: restored.length, target: rehearsalProject }));
} finally {
  await deleteApp(app);
}
