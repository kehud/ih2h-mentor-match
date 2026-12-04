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

export type SharedProfileFields = { displayName: string; email?: string; phone?: string }
  & Partial<Record<typeof SHARED_PROFILE_SECTIONS[number]['key'], string>>;

export const SHARED_EMAIL = /^[a-zA-Z0-9._+%-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
export const SHARED_PHONE = /^\+[1-9][0-9]{7,14}$/;

export function sharedProfileFields(data: Readonly<Record<string, unknown>> | undefined): SharedProfileFields {
  function clean(key: string): string {
    const value = data?.[key];
    return typeof value === 'string' ? value.trim() : '';
  }

  const fields: SharedProfileFields = { displayName: clean('displayName') };
  for (const { key } of SHARED_PROFILE_SECTIONS) {
    const value = clean(key);
    if (value) fields[key] = value;
  }
  const email = clean('email');
  const phone = clean('phone');
  if (email.length <= 254 && SHARED_EMAIL.test(email)) fields.email = email;
  if (SHARED_PHONE.test(phone)) fields.phone = phone;
  return fields;
}
