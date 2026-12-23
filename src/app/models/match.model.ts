import type { AppLanguage } from '../services/language.service';

export type LocalizedField<T> = Record<AppLanguage, T>;
export type LegacyLocalizedField<T> = LocalizedField<T> | T;

interface MatchFields {
  menteeUid: string;
  menteeId?: string;
  mentorUid?: string;
  mentorKey: string;

  rank: number;
  matchScore: number;

  mentorDisplayName: string;
  mentorBio: LegacyLocalizedField<string>;
  mentorProfessionalBackground: LegacyLocalizedField<string>;

  mentorInterests: LegacyLocalizedField<string[]>;

  decision: 'pending' | 'liked' | 'passed' | 'selected';

  generatedAt: unknown;
}

export interface StoredMatch extends MatchFields {
  id: string;
}

export interface Match extends MatchFields {
  id?: string;
  reasons: LegacyLocalizedField<string[]>;
  matchedAreas: LegacyLocalizedField<string[]>;
}

// Keep historical directional fields out of the cache and the displayed match.
export function readMatchRoot(id: string, data: Record<string, unknown>): StoredMatch {
  const { reasons: _reasons, matchedAreas: _areas, ...fields } = data;
  return { ...fields, id } as StoredMatch;
}

export function matchBelongsTo(match: Partial<Pick<MatchFields, 'menteeUid'>>, uid: string): boolean {
  return typeof match.menteeUid === 'string' && match.menteeUid === uid;
}

export function matchDetails(data: Record<string, unknown> | undefined) {
  const strings = (field: string) => {
    const value = data?.[field];
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
  };
  return {
    reasons: { en: strings('reasonsEn'), he: strings('reasonsHe') },
    matchedAreas: { en: strings('matchedAreasEn'), he: strings('matchedAreasHe') }
  };
}
