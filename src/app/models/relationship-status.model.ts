export interface InvitationSummary {
  invitationId?: string;
  invitationState?: 'approved' | 'preparing' | 'sending' | 'failed' | 'uncertain' | 'sent';
  invitationApprovedAt?: unknown;
  invitationUpdatedAt?: unknown;
  firstInvitedAt?: unknown;
  invitedAt?: unknown;
}

export type RelationshipStatus = 'selected' | 'pendingInvitation' | 'invited' | 'connected';

export function getRelationshipStatus(
  invitation: Pick<InvitationSummary, 'invitationId' | 'invitationState' | 'invitedAt'> | undefined,
  connected: boolean
): RelationshipStatus {
  if (connected) return 'connected';
  if (invitation?.invitedAt || invitation?.invitationState === 'sent') return 'invited';
  return invitation?.invitationId ? 'pendingInvitation' : 'selected';
}
