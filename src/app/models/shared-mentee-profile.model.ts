import { Timestamp } from 'firebase/firestore';
import type { MentorAssignment } from './admin.model';

export const SHARED_PROFILE_SECTIONS = [
  { key: 'summaryEn', en: 'Overview (English)', he: 'סקירה' },
  { key: 'summaryHe', en: 'Overview (Hebrew)', he: 'סקירה' },
  { key: 'personalBackground', en: 'Personal background', he: 'רקע אישי' },
  { key: 'professionalBackground', en: 'Professional background', he: 'רקע מקצועי' },
  { key: 'goals', en: 'Goals', he: 'מטרות' },
  { key: 'interests', en: 'Interests', he: 'תחומי עניין' },
  { key: 'hobbies', en: 'Hobbies', he: 'תחביבים' },
  { key: 'matchReasons', en: 'Match reasons', he: 'סיבות להתאמה' },
  { key: 'sharedInterests', en: 'Shared interests', he: 'תחומי עניין משותפים' }
] as const;

export const SHARED_EXTRA_SECTIONS = SHARED_PROFILE_SECTIONS.filter(({ key }) =>
  key === 'goals' || key === 'interests' || key === 'hobbies'
);

type SectionKey = typeof SHARED_PROFILE_SECTIONS[number]['key'];
type LocalizedKey = Exclude<SectionKey, 'summaryEn' | 'summaryHe'>;
export type SharedProfileFields = { displayName: string; email?: string; phone?: string }
  & Partial<Record<SectionKey | `${LocalizedKey}${'En' | 'He'}`, string>>;

export function sharedSection(profile: SharedProfileFields, key: SectionKey, language: 'en' | 'he'): string | undefined {
  if (key === 'summaryEn' || key === 'summaryHe') return profile[key];
  return (language === 'he' ? profile[`${key}He`] || profile[`${key}En`] : profile[`${key}En`] || profile[`${key}He`])
    || profile[key];
}

export function connectionTags(value?: string): string[] {
  return value?.split(/\r?\n/).map(item => item.trim()).filter(Boolean) ?? [];
}

export function approvedMentorProfile(assignment: MentorAssignment, value: unknown): SharedProfileFields | null {
  if (!value || typeof value !== 'object' || !assignment.mentorUid) return null;
  const profile = value as Record<string, unknown>;
  if (profile['mentorUid'] !== assignment.mentorUid || profile['menteeUid'] !== assignment.menteeUid
    || !(profile['approvedAt'] instanceof Timestamp) || !(assignment.assignedAt instanceof Timestamp)
    || !(profile['assignedAt'] instanceof Timestamp) || !profile['assignedAt'].isEqual(assignment.assignedAt)) return null;
  return sharedProfileFields(profile);
}

export const SHARED_EMAIL = /^[a-zA-Z0-9._+%-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
export const SHARED_PHONE = /^\+[1-9][0-9]{7,14}$/;

export function normalizeSharedEmail(value?: string): string | undefined {
  const email = value?.trim() ?? '';
  return email.length <= 254 && SHARED_EMAIL.test(email) ? email : undefined;
}

export function normalizeSharedPhone(value?: string): string | undefined {
  const trimmed = value?.trim() ?? '';
  if (!/^\+?[\d ().-]+$/.test(trimmed)) return undefined;
  const compact = trimmed.replace(/[ ().-]/g, '');
  if (/^05\d{8}$/.test(compact)) return '+972' + compact.slice(1);
  const international = compact.startsWith('00') ? '+' + compact.slice(2) : compact;
  return SHARED_PHONE.test(international) ? international : undefined;
}

export function sharedProfileFields(data: Readonly<Record<string, unknown>> | undefined): SharedProfileFields {
  function clean(key: string): string {
    const value = data?.[key];
    return typeof value === 'string' ? value.trim() : '';
  }

  const fields: SharedProfileFields = { displayName: clean('displayName') };
  for (const { key } of SHARED_PROFILE_SECTIONS) {
    const value = clean(key);
    if (value) fields[key] = value;
    if (key !== 'summaryEn' && key !== 'summaryHe') {
      for (const suffix of ['En', 'He'] as const) {
        const translated = clean(key + suffix);
        if (translated) fields[`${key}${suffix}`] = translated;
      }
    }
  }
  const email = normalizeSharedEmail(clean('email'));
  const phone = normalizeSharedPhone(clean('phone'));
  if (email) fields.email = email;
  if (phone) fields.phone = phone;
  return fields;
}
