import { Mentee } from './mentee.model';
import type { Match } from './match.model';
import type { InvitationSummary, RelationshipStatus } from './relationship-status.model';

export interface AdminMentee extends Mentee {
  id: string;
}

export interface MentorAssignment extends InvitationSummary {
  id: string;
  menteeUid: string;
  mentorUid?: string;
  matchId?: string;
  assignedAt?: unknown;
  accessState?: 'approved' | 'revoked';
  portalAssignmentAt?: unknown;
  portalMenteeUid?: string;
  firstPortalAccessAt?: unknown;
}

export interface AdminMentor {
  id: string;
  mentorUid?: string;
  mentorFullName?: string;
  mentorEmail?: string;
}

export interface AdminMenteeRow extends AdminMentee {
  mentorName: string | null;
  mentorEmail: string | null;
  lastLoginAt?: unknown;
  firstLoginAt?: unknown;
  assignedMentorKeys: string[];
  selectionStatus: 'selected' | 'waiting';
}

export interface AdminTopMatch {
  id: string;
  mentorKey: string;
  rank: number;
  mentorFullName: string | null;
  mentorEmail: string | null;
  matchScore: number;
  decision: Match['decision'];
  isSelected: boolean;
  isUnavailable: boolean;
}

export interface AdminMentorRow extends AdminMentor, InvitationSummary {
  activeMatchCount: number;
  activeMatchCountsByCohort: Map<string | null, number>;
  assignmentStatus: 'available' | 'assigned';
  assignedMenteeUid: string | null;
  selectionMenteeUids?: string[];
  assignedMatchId?: string;
  connectedMenteeUid?: string;
  assignedMenteeName: string | null;
  assignedMenteeEmail: string | null;
  assignedAt?: unknown;
  accessState?: 'approved' | 'revoked';
}

export const RELATIONSHIP_STATUSES = {
  selected: 'Selected',
  pendingInvitation: 'Pending Invitation',
  invited: 'Invited',
  connected: 'Connected'
} as const satisfies Record<RelationshipStatus, string>;

export interface AdminRelationshipRow extends InvitationSummary {
  mentee: AdminMenteeRow;
  mentorKey: string;
  status: RelationshipStatus;
  accessState?: 'approved' | 'revoked';
}

export interface AdminDashboard {
  totalMentees: number;
  selectedCount: number;
  waitingCount: number;
  assignedMentorsCount: number;
  selectionPercentage: number;
  neverLoggedInCount: number;
  rows: AdminMenteeRow[];
  mentorRows: AdminMentorRow[];
  recentSelections: AdminMenteeRow[];
}
