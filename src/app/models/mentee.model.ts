export interface Mentee {
  email: string;
  displayName?: string;
  firstName: string;
  lastName: string;
  status: 'active' | 'inactive';
  selectedMatchId?: string;
  selectedMentorKey?: string;
  selectedMentorRank?: number;
  selectedAt?: unknown;
  firstSelectionAt?: unknown;
  cohort?: string;
  createdAt?: unknown;
  feedbackActionCount?: number;
}

export interface MenteeAccount {
  email?: string;
  status?: Mentee['status'];
  createdAt?: unknown;
  firstSelectionAt?: unknown;
  feedbackActionCount?: number;
  selection?: { matchId: string; mentorKey: string };
}

export interface RoleProfile {
  uid: string;
  displayName?: string;
  firstName?: string;
  lastName?: string;
  cohort?: string;
}

export function profileText(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

export function mergeMenteeProfile(legacy: Mentee, canonical?: RoleProfile): Mentee {
  return {
    ...legacy,
    displayName: profileText(canonical?.displayName),
    firstName: profileText(canonical?.firstName) ?? legacy.firstName,
    lastName: profileText(canonical?.lastName) ?? legacy.lastName,
    cohort: profileText(canonical?.cohort) ?? legacy.cohort
  };
}

export function canonicalMentee(account: MenteeAccount, profile?: RoleProfile): Mentee {
  return mergeMenteeProfile({
    email: account.email ?? '',
    firstName: '',
    lastName: '',
    status: account.status ?? 'active',
    createdAt: account.createdAt,
    firstSelectionAt: account.firstSelectionAt,
    feedbackActionCount: account.feedbackActionCount,
    selectedMatchId: account.selection?.matchId,
    selectedMentorKey: account.selection?.mentorKey
  }, profile);
}
