/**
 * One-time Auth UID repair. Run from the repository root; dry-run is the default.
 * Credentials: GOOGLE_APPLICATION_CREDENTIALS or the existing private service account.
 * Pause application writes during migration. Each email is an atomic transaction;
 * failures stop the run, and already committed emails are safe to rerun.
 * Existing destination documents must be identical; conflicting data is never overwritten.
 * Subcollections are not migrated: sources with subcollections are refused.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { cert, initializeApp, deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const normalize = value => typeof value === 'string' ? value.trim().toLowerCase() : '';

export async function migrate(db, auth, apply = false) {
  const [users, mentees] = await Promise.all([
    db.collection('users').get(), db.collection('mentees').get()
  ]);
  const emails = new Set();
  for (const doc of [...mentees.docs, ...users.docs.filter(doc => doc.get('role') === 'mentee')]) {
    const email = normalize(doc.get('email'));
    if (!email) throw new Error(`Missing email on ${doc.ref.path}`);
    emails.add(email);
  }
  const plans = [];
  // Resolve and validate every identity before making any writes.
  for (const email of [...emails].sort()) {
    const current = await auth.getUserByEmail(email);
    const records = [...users.docs, ...mentees.docs].filter(doc => normalize(doc.get('email')) === email);
    const oldUids = [...new Set(records.map(doc => doc.id))].filter(uid => uid !== current.uid);
    if (oldUids.length > 1) throw new Error(`Ambiguous old UIDs for ${email}: ${oldUids.join(', ')}`);
    if (!oldUids.length) {
      console.log(`UNCHANGED ${email}: ${current.uid}`);
      continue;
    }
    const oldUid = oldUids[0];
    // Never move records whose former UID now belongs to another live account.
    try {
      await auth.getUser(oldUid);
      throw new Error(`Old UID ${oldUid} still belongs to a Firebase Auth user`);
    } catch (error) {
      if (error.code !== 'auth/user-not-found') throw error;
    }
    const sources = ['users', 'mentees'].map(collection => db.collection(collection).doc(oldUid));
    for (const ref of sources) {
      if ((await ref.listCollections()).length) throw new Error(`Subcollections require manual migration: ${ref.path}`);
    }
    plans.push({ email, oldUid, newUid: current.uid });
  }

  async function processPlan(plan, write) {
    const { email, oldUid, newUid } = plan;
    return db.runTransaction(async tx => {
      const refs = ['users', 'mentees'].flatMap(collection => [
        db.collection(collection).doc(oldUid), db.collection(collection).doc(newUid)
      ]);
      const [oldUser, newUser, oldMentee, newMentee] = await tx.getAll(...refs);
      const matches = await tx.get(db.collection('matches').where('menteeId', '==', oldUid));
      const [oldOwned, newOwned, oldProfile, newProfile] = await Promise.all([
        tx.get(db.collection('matches').where('menteeUid', '==', oldUid)),
        tx.get(db.collection('matches').where('menteeUid', '==', newUid)),
        tx.get(db.doc(`menteeProfiles/${oldUid}`)),
        tx.get(db.doc(`menteeProfiles/${newUid}`))
      ]);
      if (!oldOwned.empty || !newOwned.empty || oldProfile.exists || newProfile.exists
          || oldUser.get('selection') !== undefined || newUser.get('selection') !== undefined
          || matches.docs.some(match => match.get('menteeUid') !== undefined)) {
        throw new Error('Legacy UID repair cannot move canonical mentee records.');
      }
      const assignments = await tx.get(db.collection('mentorAssignments').where('menteeUid', '==', oldUid));
      for (const [source, destination] of [[oldUser, newUser], [oldMentee, newMentee]]) {
        if (!source.exists || normalize(source.get('email')) !== email) {
          throw new Error(`Missing or mismatched source: ${source.ref.path} (${email})`);
        }
        if (destination.exists && !isDeepStrictEqual(source.data(), destination.data())) {
          throw new Error(`Conflicting destination: ${destination.ref.path} (${email})`);
        }
      }
      if (oldUser.get('role') !== 'mentee') throw new Error(`Source user is not a mentee: ${oldUser.ref.path}`);
      const writes = 4 + matches.size + assignments.size;
      if (writes > 500) throw new Error(`${email} requires ${writes} writes; exceeds atomic migration limit`);
      if (write) {
        tx.set(newUser.ref, oldUser.data());
        tx.set(newMentee.ref, oldMentee.data());
        // Preserve document IDs and every content, ranking, and selection field.
        for (const doc of matches.docs) tx.update(doc.ref, { menteeId: newUid });
        for (const doc of assignments.docs) tx.update(doc.ref, { menteeUid: newUid });
        // Deletes become visible only with the successful atomic commit above.
        tx.delete(oldUser.ref);
        tx.delete(oldMentee.ref);
      }
      return { ...plan, matches: matches.size, mentorAssignments: assignments.size };
    }, { readOnly: !write });
  }

  for (const plan of plans) {
    const result = await processPlan(plan, false);
    console.log(`PLAN ${JSON.stringify(result)}`);
  }
  if (!apply) {
    console.log(`Dry run: ${plans.length} mentee(s). No writes performed. Use --apply to execute.`);
    return;
  }
  for (const plan of plans) {
    const current = await auth.getUserByEmail(plan.email);
    if (current.uid !== plan.newUid) throw new Error(`Auth UID changed during migration: ${plan.email}`);
    console.log(`MIGRATED ${JSON.stringify(await processPlan(plan, true))}`);
  }
  console.log(`Completed ${plans.length} mentee migration(s).`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--apply')) throw new Error('Usage: node scripts/migrate-mentee-uids.mjs [--apply]');
  const credentialPath = path.resolve(process.env.GOOGLE_APPLICATION_CREDENTIALS ||
    'private/mentor-mentee-mvp-firebase-adminsdk-fbsvc-8d1faf26c9.json');
  const serviceAccount = JSON.parse(fs.readFileSync(credentialPath, 'utf8'));
  const app = initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id });
  console.log(`Project: ${serviceAccount.project_id}; mode: ${args.includes('--apply') ? 'APPLY' : 'DRY RUN'}`);
  try {
    await migrate(getFirestore(app), getAuth(app), args.includes('--apply'));
  } finally {
    await deleteApp(app);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(`Migration stopped: ${error.message}`);
    process.exitCode = 1;
  });
}
