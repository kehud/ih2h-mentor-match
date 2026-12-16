import type { AppLanguage } from '../services/language.service';

export type LocalizedField<T> = Record<AppLanguage, T>;
export type LegacyLocalizedField<T> = LocalizedField<T> | T;

export interface Match {
  id?: string;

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
  reasons: LegacyLocalizedField<string[]>;
  matchedAreas: LegacyLocalizedField<string[]>;

  decision: 'pending' | 'liked' | 'passed' | 'selected';

  generatedAt: unknown;
}


export function matchBelongsTo(match: Partial<Pick<Match, 'menteeUid'>>, uid: string): boolean {
  return typeof match.menteeUid === 'string' && match.menteeUid === uid;
}
