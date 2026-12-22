import { Timestamp } from 'firebase-admin/firestore';

const localizedSections = ['personalBackground', 'professionalBackground', 'goals', 'interests', 'hobbies', 'matchReasons', 'sharedInterests'];
const sharedTextFields = ['summaryEn', 'summaryHe',
  ...localizedSections.flatMap(field => [field, field + 'En', field + 'He'])];
const sharedProfileKeys = new Set([
  'menteeUid', 'mentorUid', 'assignedAt', 'approvedAt', 'displayName', 'email', 'phone', ...sharedTextFields
]);
const canonicalKeys = new Set(['uid', 'displayName', 'firstName', 'lastName', 'cohort', 'languages', 'email', 'phone', 'summaryEn', 'summaryHe',
  ...['personalBackground', 'professionalBackground', 'goals', 'interests', 'hobbies']
    .flatMap(field => [field + 'En', field + 'He'])]);

export function canonicalInvitationName(profile, uid) {
  if (!profile || profile.uid !== uid || !Object.keys(profile).every(key => canonicalKeys.has(key))) return undefined;
  const { displayName, firstName = '', lastName = '' } = profile;
  if ((displayName !== undefined && typeof displayName !== 'string')
    || typeof firstName !== 'string' || typeof lastName !== 'string') return undefined;
  const name = displayName || [firstName, lastName].filter(Boolean).join(' ');
  return name.length <= 200 && name.trim() && !name.includes('@') && !/[\r\n]/.test(name) ? name.trim() : undefined;
}

export function isApprovedProfile(profile, assignment) {
  return !!profile && !!assignment && profile.menteeUid === assignment.menteeUid
    && profile.assignedAt instanceof Timestamp && assignment.assignedAt instanceof Timestamp
    && profile.assignedAt.isEqual(assignment.assignedAt)
    && (!('mentorUid' in profile) || (typeof profile.mentorUid === 'string' && profile.mentorUid === assignment.mentorUid))
    && Object.keys(profile).every(key => sharedProfileKeys.has(key))
    && typeof profile.displayName === 'string' && profile.displayName.trim() && profile.displayName.length <= 200
    && (!('approvedAt' in profile) || profile.approvedAt instanceof Timestamp)
    && sharedTextFields.every(key => !(key in profile) || (typeof profile[key] === 'string' && profile[key].length <= 2000))
    && (!('email' in profile) || (typeof profile.email === 'string' && profile.email.length <= 254
        && /^[a-zA-Z0-9._+%-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(profile.email)))
    && (!('phone' in profile) || (typeof profile.phone === 'string' && /^\+[1-9][0-9]{7,14}$/.test(profile.phone)));
}

