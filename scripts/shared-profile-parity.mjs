import { Timestamp } from 'firebase-admin/firestore';
import { sameFirestoreValue } from './migration-recovery.mjs';

export const profileFields = ['displayName', 'firstName', 'lastName', 'cohort', 'languages', 'email', 'phone', 'summaryEn', 'summaryHe',
  ...['personalBackground', 'professionalBackground', 'goals', 'interests', 'hobbies']
    .flatMap(field => [field + 'En', field + 'He'])];
const restricted = ['email', 'phone', 'matchReasonsEn', 'matchReasonsHe'];
const sharedInterestFields = ['sharedInterestsEn', 'sharedInterestsHe'];
const evidence = new Set(['menteeUid', 'mentorUid', 'assignedAt', 'approvedAt']);
const text = value => typeof value === 'string' ? value.trim() : '';
const sameTime = (left, right) => left instanceof Timestamp && right instanceof Timestamp && left.isEqual(right);

export function sharedProfileParity({ mentorFacing, mentorKey, legacy, assignment, mentor, mentee, profile, match, disclosure, view, v3 = false }) {
  const holds = [];
  const hold = (field, issue, cause = 'field-mapping') => holds.push({ field, issue, cause });
  if (!assignment || !sameTime(legacy.assignedAt, assignment.assignedAt) || legacy.menteeUid !== assignment.menteeUid
    || (legacy.mentorUid !== undefined && legacy.mentorUid !== assignment.mentorUid)) {
    hold('assignedAt', 'Historical or conflicting assignment. Preserve the projection in the archive.', 'recipient-access');
    return holds;
  }
  const subjectUid = mentorFacing ? assignment.menteeUid : assignment.mentorUid;
  const readableProfile = typeof subjectUid === 'string' && profile?.uid === subjectUid
    && mentor?.role === 'mentor' && mentor.mentorKey === mentorKey && mentee?.role === 'mentee'
    && Object.keys(profile).every(field => field === 'uid' || profileFields.includes(field));
  if (!readableProfile) hold('uid', 'Canonical profile or role link fails the counterpart read contract.',
    profile ? 'recipient-access' : 'missing-data');
  const exactMatch = typeof assignment.matchId === 'string' && match?.mentorKey === mentorKey
    && match.mentorUid === assignment.mentorUid && match.menteeUid === assignment.menteeUid
    && match.decision === 'selected';
  const readableDisclosure = exactMatch && disclosure?.matchId === assignment.matchId
    && sameTime(disclosure.assignedAt, assignment.assignedAt) && disclosure.approvedAt instanceof Timestamp
    && Object.keys(disclosure).every(field => ['assignedAt', 'matchId', 'approvedAt', ...restricted,
      ...(mentorFacing ? sharedInterestFields : [])].includes(field))
    && sharedInterestFields.every(field => disclosure[field] === undefined
      || (typeof disclosure[field] === 'string' && disclosure[field].length <= 2000));

  if (v3 && (!exactMatch || assignment.accessState !== 'approved'
      || !sameTime(assignment.accessFor?.assignedAt, assignment.assignedAt)
      || assignment.accessFor?.menteeUid !== assignment.menteeUid
      || assignment.accessFor?.mentorUid !== assignment.mentorUid
      || assignment.accessFor?.matchId !== assignment.matchId)) {
    hold('assignment', 'The V3 assignment instance is not approved.', 'recipient-access');
  }

  for (const [field, value] of Object.entries(legacy)) {
    if (evidence.has(field)) continue;
    if (v3 && /^(matchReasons|sharedInterests)(En|He)?$/.test(field)) {
      const stem = field.startsWith('matchReasons') ? 'reasons' : 'matchedAreas';
      const localized = suffix => Array.isArray(view?.[stem + suffix])
        ? view[stem + suffix].map(text).filter(Boolean).join('\n') : '';
      const en = localized('En');
      const he = localized('He');
      const locale = field.slice(-2);
      const equivalent = locale === 'En' ? en === text(value) : locale === 'He'
        ? he === text(value) : !!text(value) && (en || he) === text(value) && (he || en) === text(value);
      if (!equivalent) hold(field, 'The assigned audience view is missing or differs.',
        !en && !he ? 'missing-data' : 'different-value');
    } else if (v3 && ['email', 'phone'].includes(field) && text(profile?.[field])) {
      if (!readableProfile || text(profile[field]) !== text(value)) {
        hold(field, 'Canonical contact differs from the approved legacy contact.',
          !readableProfile ? 'recipient-access' : 'different-value');
      }
    } else if (restricted.includes(field)) {
      if (!readableDisclosure || !text(value) || text(disclosure[field]) !== text(value)) {
        hold(field, 'Recipient disclosure does not preserve the approved legacy value.',
          !disclosure ? 'missing-data' : !readableDisclosure ? 'recipient-access'
            : disclosure[field] === undefined ? 'missing-data' : 'different-value');
      }
    } else if (/^sharedInterests(En|He)?$/.test(field)) {
      if (mentorFacing) {
        const english = text(disclosure?.sharedInterestsEn);
        const hebrew = text(disclosure?.sharedInterestsHe);
        const equivalent = field === 'sharedInterests'
          ? (english || hebrew) === text(value) && (hebrew || english) === text(value)
          : text(disclosure?.[field]) === text(value);
        if (!readableDisclosure || !text(value) || !equivalent) {
          hold(field, 'Mentor-recipient disclosure does not preserve the approved legacy shared interests.',
            !disclosure ? 'missing-data' : !readableDisclosure ? 'recipient-access'
              : (field === 'sharedInterests' ? !english && !hebrew : disclosure[field] === undefined)
                ? 'missing-data' : 'different-value');
        }
      } else {
        const language = field.slice('sharedInterests'.length).toLowerCase();
        const areas = Array.isArray(match?.matchedAreas) ? match.matchedAreas : match?.matchedAreas?.[language];
        if (!language || !exactMatch || !Array.isArray(areas) || areas.map(text).filter(Boolean).join('\n') !== text(value)) {
          hold(field, 'No verified equivalent in the mentee-readable match areas.',
            !language ? 'field-mapping' : !exactMatch ? 'recipient-access'
              : areas === undefined ? 'missing-data' : 'different-value');
        }
      }
    } else if (profileFields.includes(field)) {
      const counterpart = field === 'displayName'
        ? text(profile?.displayName) || [text(profile?.firstName), text(profile?.lastName)].filter(Boolean).join(' ')
        : profile?.[field];
      const equal = typeof value === 'string' ? text(value) === text(counterpart)
        : sameFirestoreValue(value, counterpart);
      if (!readableProfile || counterpart === undefined || !equal) {
        hold(field, 'Canonical profile does not preserve the approved legacy value.',
          !profile || counterpart === undefined ? 'missing-data' : !readableProfile ? 'recipient-access' : 'different-value');
      }
    } else {
      hold('unmapped', 'Legacy field requires explicit mapping and consent review.');
    }
  }
  return holds;
}
