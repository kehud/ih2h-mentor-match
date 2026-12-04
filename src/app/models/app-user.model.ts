export type AppRole = 'admin' | 'mentee' | 'mentor';

export function homeForRole(role: unknown): string {
  return role === 'admin' ? '/admin' : role === 'mentor' ? '/my-mentee' : '/matches';
}

export interface AppUser {
  email: string;
  role: AppRole;
  canApproveInvitations?: boolean;
  mentorKey?: string;
  lastLoginAt?: unknown;
  firstLoginAt?: unknown;
  firstPortalAccessAt?: unknown;
  lastPortalAccessAt?: unknown;
}
