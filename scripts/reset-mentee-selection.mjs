import fs from 'node:fs';
import path from 'node:path';

import { cert, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

const SERVICE_ACCOUNT_PATH = path.resolve(
  'private/mentor-mentee-mvp-firebase-adminsdk-fbsvc-8d1faf26c9.json'
);
const menteeEmail = String(process.argv[2] ?? '').trim().toLowerCase();

if (!menteeEmail || process.argv.length !== 3) {
  console.error('Usage: node scripts/reset-mentee-selection.mjs <mentee-email>');
  process.exit(1);
}

if (!fs.existsSync(SERVICE_ACCOUNT_PATH)) {
  console.error(`Firebase service account not found: ${SERVICE_ACCOUNT_PATH}`);
  process.exit(1);
}

const serviceAccount = JSON.parse(
  fs.readFileSync(SERVICE_ACCOUNT_PATH, 'utf8')
);

initializeApp({
  credential: cert(serviceAccount)
});

const auth = getAuth();
const db = getFirestore();
const authUser = await auth.getUserByEmail(menteeEmail);
const userRef = db.collection('users').doc(authUser.uid);

await db.runTransaction(async transaction => {
  const role = await transaction.get(userRef);

  if (role.get('role') !== 'mentee') {
    throw new Error(`Mentee profile not found for ${menteeEmail}.`);
  }

  const selectedMentorKey = role.get('selection.mentorKey');
  const selectedMatchId = role.get('selection.matchId');

  if (typeof selectedMentorKey !== 'string' || !selectedMentorKey) {
    throw new Error(`No final mentor selection found for ${menteeEmail}.`);
  }

  if (typeof selectedMatchId !== 'string' || !selectedMatchId) {
    throw new Error(`Selected match ID is missing for ${menteeEmail}.`);
  }

  const assignmentRef = db.collection('mentorAssignments').doc(selectedMentorKey);
  const selectedMatchRef = db.collection('matches').doc(selectedMatchId);
  const [selectedMatchSnapshot, assignmentSnapshot] = await Promise.all([
    transaction.get(selectedMatchRef),
    transaction.get(assignmentRef)
  ]);

  if (
    !selectedMatchSnapshot.exists
    || selectedMatchSnapshot.get('menteeUid') !== authUser.uid
    || selectedMatchSnapshot.get('mentorKey') !== selectedMentorKey
    || selectedMatchSnapshot.get('decision') !== 'selected'
  ) {
    throw new Error(`Selected match is invalid for ${menteeEmail}.`);
  }

  if (!assignmentSnapshot.exists || assignmentSnapshot.get('menteeUid') !== authUser.uid
    || (assignmentSnapshot.get('matchId') ?? selectedMatchId) !== selectedMatchId) {
    throw new Error(`Mentor assignment is invalid for ${menteeEmail}.`);
  }

  transaction.update(userRef, { selection: FieldValue.delete() });
  transaction.delete(assignmentRef);
  transaction.update(selectedMatchRef, { decision: 'pending' });
});

console.log(`Reset final mentor selection for ${menteeEmail}.`);
