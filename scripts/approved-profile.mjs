import { Timestamp } from 'firebase-admin/firestore';

const localizedSections = ['personalBackground', 'professionalBackground', 'goals', 'interests', 'hobbies', 'matchReasons', 'sharedInterests'];
const sharedTextFields = ['summaryEn', 'summaryHe',
  ...localizedSections.flatMap(field => [field, field + 'En', field + 'He'])];
const sharedProfileKeys = new Set([
  'menteeUid', 'mentorUid', 'assignedAt', 'approvedAt', 'displayName', 'email', 'phone', ...sharedTextFields
]);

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

