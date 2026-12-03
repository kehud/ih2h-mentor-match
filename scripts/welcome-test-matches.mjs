import { deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { initializeScriptFirebase } from './firebase-script-utils.mjs';
import {
  assertLiveTestDocuments, assertLiveTestUser, liveTestUid
} from './email/password-setup-link.mjs';

const testEmail = 'ehudkakun@hotmail.com';
const idPrefix = 'synthetic-welcome-email-e2e-20261203-';
const selectionFields = ['selectedMatchId', 'selectedMentorKey', 'selectedMentorRank', 'selectedAt'];
const testProfileFields = [...selectionFields, 'firstSelectionAt', 'feedbackActionCount'];
const bilingual = (en, he) => ({ en, he });
const mentors = [
  {
    name: 'Maya Brookfield', slug: 'maya-brookfield', score: 96,
    bio: bilingual(
      'Maya moved from operations into product management. She helps mentees explain how their past experience applies to a new role.',
      'מאיה עברה מתפקידי תפעול לניהול מוצר. היא עוזרת למשתתפים להסביר איך הניסיון שצברו רלוונטי לתפקיד חדש.'
    ),
    background: bilingual('Product lead at an education technology company.', 'מנהלת מוצר בחברה לטכנולוגיות חינוך.'),
    interests: bilingual(['Community volunteering', 'Hiking'], ['התנדבות בקהילה', 'טיולי הליכה']),
    reason: bilingual('Maya can help you turn a past project into a clear interview story.', 'מאיה יכולה לעזור לך להפוך פרויקט מהעבר לסיפור ברור לראיון.'),
    area: bilingual('Career transition', 'מעבר מקצועי')
  },
  {
    name: 'Daniel Hartwick', slug: 'daniel-hartwick', score: 92,
    bio: bilingual(
      'Daniel enjoys teaching people how to work with data. He starts with a practical question and builds a small project around it.',
      'דניאל אוהב ללמד אנשים לעבוד עם נתונים. הוא מתחיל בשאלה מעשית ובונה סביבה פרויקט קטן.'
    ),
    background: bilingual('Data analytics manager with experience training junior analysts.', 'מנהל אנליטיקה עם ניסיון בהכשרת אנליסטים בתחילת דרכם.'),
    interests: bilingual(['Photography', 'Data visualization'], ['צילום', 'הצגת נתונים']),
    reason: bilingual('Daniel can help you choose a manageable portfolio project and review your first draft.', 'דניאל יכול לעזור לך לבחור פרויקט שמתאים לתיק עבודות ולתת משוב על הטיוטה הראשונה.'),
    area: bilingual('Hands-on learning', 'למידה מעשית')
  },
  {
    name: 'Noa Alderstone', slug: 'noa-alderstone', score: 89,
    bio: bilingual(
      'Noa builds community programs and helps mentees find work that fits their values and day-to-day needs.',
      'נועה מפתחת תוכניות קהילתיות ועוזרת למשתתפים למצוא עבודה שמתאימה לערכים ולצרכים היומיומיים שלהם.'
    ),
    background: bilingual('Program director at a nonprofit that supports employment and training.', 'מנהלת תוכניות בעמותה שעוסקת בתעסוקה ובהכשרה מקצועית.'),
    interests: bilingual(['Urban gardening', 'Community events'], ['גינון עירוני', 'אירועים קהילתיים']),
    reason: bilingual('Noa can help you compare roles and plan conversations with people in the field.', 'נועה יכולה לעזור לך להשוות בין תפקידים ולתכנן שיחות עם אנשים בתחום.'),
    area: bilingual('Professional networking', 'בניית קשרים מקצועיים')
  },
  {
    name: 'Amir Fernwell', slug: 'amir-fernwell', score: 86,
    bio: bilingual(
      'Amir started in field service and now leads an operations team. He enjoys helping people prepare for their first leadership role.',
      'אמיר התחיל בעבודת שטח וכיום מוביל צוות תפעול. הוא אוהב לעזור לאנשים להתכונן לתפקיד הניהולי הראשון שלהם.'
    ),
    background: bilingual('Operations manager in renewable energy.', 'מנהל תפעול בתחום האנרגיה המתחדשת.'),
    interests: bilingual(['Cycling', 'Repair workshops'], ['רכיבה על אופניים', 'סדנאות תיקון']),
    reason: bilingual('Amir can help you identify examples of leadership from your previous work.', 'אמיר יכול לעזור לך לזהות דוגמאות למנהיגות מתוך הניסיון הקודם שלך.'),
    area: bilingual('Team leadership', 'הובלת צוותים')
  },
  {
    name: 'Liat Ridgewell', slug: 'liat-ridgewell', score: 82,
    bio: bilingual(
      'Liat moved from customer support into user research. She likes teaching people how to ask better questions and listen for what matters.',
      'ליאת עברה מתמיכת לקוחות למחקר משתמשים. היא אוהבת ללמד איך לשאול שאלות טובות יותר ולהקשיב למה שחשוב.'
    ),
    background: bilingual('User researcher for digital public services.', 'חוקרת משתמשים בשירותים ציבוריים דיגיטליים.'),
    interests: bilingual(['Book clubs', 'Oral history'], ['מועדוני קריאה', 'תיעוד בעל פה']),
    reason: bilingual('Liat can help you practice an informational interview and turn the feedback into next steps.', 'ליאת יכולה לעזור לך לתרגל שיחת היכרות מקצועית ולהפוך את המשוב לצעדים מעשיים.'),
    area: bilingual('Interview practice', 'תרגול ראיונות')
  }
].map((mentor, index) => ({
  ...mentor,
  rank: index + 1,
  matchId: idPrefix + (index + 1),
  mentorKey: idPrefix + mentor.slug,
  mentorEmail: mentor.slug + '+' + idPrefix + 'fixture@example.invalid'
}));

const keys = mentors.map(mentor => mentor.mentorKey);
const lists = value => bilingual([value.en], [value.he]);

async function readFixture(transaction, db) {
  const [accountDocs, matches, relatedMatches, directory, assignments, ownedAssignments] = await Promise.all([
    transaction.getAll(db.doc('users/' + liveTestUid), db.doc('mentees/' + liveTestUid)),
    transaction.getAll(...mentors.map(mentor => db.doc('matches/' + mentor.matchId))),
    transaction.get(db.collection('matches').where('mentorKey', 'in', keys)),
    transaction.getAll(...keys.map(key => db.doc('adminMentors/' + key))),
    transaction.getAll(...keys.map(key => db.doc('mentorAssignments/' + key))),
    transaction.get(db.collection('mentorAssignments').where('menteeUid', '==', liveTestUid))
  ]);
  const [role, profile] = accountDocs;
  assertLiveTestDocuments(role, profile, testEmail);
  if (!role.exists || !profile.exists) throw new Error('The reserved test account needs its existing role and profile.');

  for (const [index, mentor] of mentors.entries()) {
    const match = matches[index];
    const contact = directory[index];
    const assignment = assignments[index];
    if ((match.exists && (match.get('menteeId') !== liveTestUid || match.get('mentorKey') !== mentor.mentorKey
      || match.get('rank') !== mentor.rank))
      || (contact.exists && (contact.get('mentorEmail') !== mentor.mentorEmail || contact.get('mentorFullName') !== mentor.name))
      || (assignment.exists && assignment.get('menteeUid') !== liveTestUid)) {
      throw new Error('A fixture ID is occupied by data outside this test.');
    }
  }
  if (relatedMatches.docs.some(match => !matches.some(expected => expected.id === match.id))) {
    throw new Error('A synthetic mentor key is referenced outside the fixture.');
  }

  return { profile, matches, directory, assignments, ownedAssignments };
}

function createFixture(transaction, fixture, ownedMatches) {
  const { profile, matches, directory, assignments, ownedAssignments } = fixture;
  if (ownedMatches.size || ownedAssignments.size || [...matches, ...directory, ...assignments].some(doc => doc.exists)
    || testProfileFields.some(field => profile.get(field) !== undefined)) {
    throw new Error('The test account or fixture already has match, assignment, selection, or feedback data.');
  }

  for (const [index, mentor] of mentors.entries()) {
    transaction.create(directory[index].ref, { mentorFullName: mentor.name, mentorEmail: mentor.mentorEmail });
    transaction.create(matches[index].ref, {
      menteeId: liveTestUid,
      mentorKey: mentor.mentorKey,
      rank: mentor.rank,
      matchScore: mentor.score,
      mentorDisplayName: mentor.name,
      mentorBio: mentor.bio,
      mentorProfessionalBackground: mentor.background,
      mentorInterests: mentor.interests,
      reasons: lists(mentor.reason),
      matchedAreas: lists(mentor.area),
      decision: 'pending',
      generatedAt: FieldValue.serverTimestamp()
    });
  }
}

function cleanupFixture(transaction, fixture, ownedMatches) {
  const { profile, matches, directory, assignments, ownedAssignments } = fixture;
  const selectedId = profile.get('selectedMatchId');
  const selectedKey = profile.get('selectedMentorKey');
  const byId = mentors.find(mentor => mentor.matchId === selectedId);
  const byKey = mentors.find(mentor => mentor.mentorKey === selectedKey);
  const hasFixtureSelection = Boolean(byId || byKey);
  if (hasFixtureSelection && ((selectedId !== undefined && !byId) || (selectedKey !== undefined && !byKey)
    || (byId && byKey && byId !== byKey))) {
    throw new Error('The test selection references conflicting records.');
  }

  const fieldsToClear = hasFixtureSelection ? [...selectionFields] : [];
  const onlyFixtureData = ownedMatches.docs.every(match => matches.some(expected => expected.id === match.id))
    && ownedAssignments.docs.every(assignment => keys.includes(assignment.id))
    && (hasFixtureSelection || selectionFields.every(field => profile.get(field) === undefined));
  // Creation required these counters to be absent. Restore that state after an isolated test.
  if (onlyFixtureData && matches.some(match => match.exists)) {
    fieldsToClear.push('firstSelectionAt', 'feedbackActionCount');
  }

  const profileUpdates = fieldsToClear.filter(field => profile.get(field) !== undefined);
  if (profileUpdates.length) {
    transaction.update(profile.ref, Object.fromEntries(profileUpdates.map(field => [field, FieldValue.delete()])));
  }
  const documents = [...matches, ...directory, ...assignments].filter(doc => doc.exists);
  for (const document of documents) transaction.delete(document.ref);
  return { deletedMatches: matches.filter(doc => doc.exists).length,
    deletedMentors: directory.filter(doc => doc.exists).length,
    deletedAssignments: assignments.filter(doc => doc.exists).length, clearedProfileFields: profileUpdates };
}

async function main() {
  const [action, flag, ...extra] = process.argv.slice(2);
  if (!['create', 'verify', 'cleanup'].includes(action) || flag !== '--live' || extra.length) {
    throw new Error('Usage: node scripts/welcome-test-matches.mjs <create|verify|cleanup> --live');
  }
  const { app, target } = initializeScriptFirebase({ live: true, requireFirestore: true });
  try {
    const auth = getAuth(app);
    const [account, byEmail] = await Promise.all([auth.getUser(liveTestUid), auth.getUserByEmail(testEmail)]);
    assertLiveTestUser(account);
    if (account.email !== testEmail || byEmail.uid !== liveTestUid) throw new Error('The reserved account identity changed.');

    const db = getFirestore(app);
    const result = await db.runTransaction(async transaction => {
      const fixture = await readFixture(transaction, db);
      if (action === 'verify') {
        if ([...fixture.matches, ...fixture.directory].some(doc => !doc.exists)) {
          throw new Error('The fixture is incomplete.');
        }
        return { matches: fixture.matches.map(match => ({
          id: match.id, rank: match.get('rank'), name: match.get('mentorDisplayName'), decision: match.get('decision')
        })), assignments: fixture.assignments.filter(doc => doc.exists).length };
      }
      const ownedMatches = await transaction.get(db.collection('matches').where('menteeId', '==', liveTestUid));
      if (action === 'cleanup') return cleanupFixture(transaction, fixture, ownedMatches);
      createFixture(transaction, fixture, ownedMatches);
      return { createdMatches: mentors.length, createdMentors: mentors.length };
    }, { readOnly: action === 'verify' });
    console.log(JSON.stringify({ action, project: target, uid: liveTestUid, ...result }, null, 2));
  } finally {
    await deleteApp(app);
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
