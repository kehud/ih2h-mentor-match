import { Injectable, inject } from '@angular/core';
import {
  Firestore,
  Timestamp,
  collection,
  deleteField,
  doc,
  getDocs,
  getDocFromServer,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
  where
} from '@angular/fire/firestore';

import {
  AdminDashboard,
  AdminMentor,
  AdminMentorRow,
  AdminMentee,
  AdminMenteeRow,
  AdminTopMatch,
  MentorAssignment
} from '../models/admin.model';
import { Match } from '../models/match.model';

export function normalizeAdminCohort(cohort: unknown): string | null {
  return typeof cohort === 'string' ? cohort.trim() || null : null;
}

@Injectable({
  providedIn: 'root'
})
export class AdminService {
  private readonly firestore = inject(Firestore);
  private cachedMatches: Match[] | null = null;

  isLocalOperatorUI(): boolean {
    return ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
  }

  async canApproveInvitations(uid: string): Promise<boolean> {
    if (!this.isLocalOperatorUI()) return false;
    const user = await getDocFromServer(doc(this.firestore, 'users', uid));
    return user.get('role') === 'admin' && user.get('canApproveInvitations') === true;
  }

  async queueInvitation(
    uid: string,
    mentee: AdminMenteeRow,
    mentor: AdminMentorRow,
    resendOf?: string
  ): Promise<string> {
    const assignedAt = mentor.assignedAt;
    const recipient = mentee.mentorEmail;
    if (!this.isLocalOperatorUI() || !(assignedAt instanceof Timestamp) || !recipient) {
      throw new Error('Refresh and check the assignment and invitation recipient.');
    }
    const profileRef = doc(this.firestore, 'mentorSharedProfiles', mentor.id);
    const job = doc(collection(this.firestore, 'mentorInvitations'));
    await runTransaction(this.firestore, async transaction => {
      const profile = await transaction.get(profileRef);
      const prior: unknown = profile.get('assignedAt');
      const now = serverTimestamp();
      if (profile.get('menteeUid') !== mentee.id || !(prior instanceof Timestamp) || !prior.isEqual(assignedAt)) {
        // Only the existing account name may be copied. Never fall back to the login email.
        const displayName = [mentee.firstName, mentee.lastName].filter(Boolean).join(' ');
        if (!displayName.trim() || displayName.includes('@')) throw new Error('The mentee has no shareable display name.');
        transaction.set(profileRef, { displayName, menteeUid: mentee.id, assignedAt, approvedAt: now });
      }
      transaction.set(job, {
        mentorKey: mentor.id, menteeUid: mentee.id, assignedAt, recipient,
        approvedBy: uid, approvedAt: now, state: 'approved', ...(resendOf ? { resendOf } : {})
      });
      transaction.update(doc(this.firestore, 'mentorAssignments', mentor.id), {
        invitationId: job.id, invitationState: 'approved', invitationApprovedAt: now
      });
    });
    return job.id;
  }

  async getDashboard(): Promise<AdminDashboard> {
    const [menteesSnapshot, assignmentsSnapshot, mentorsSnapshot, usersSnapshot, matchesSnapshot] = await Promise.all([
      getDocs(collection(this.firestore, 'mentees')),
      getDocs(collection(this.firestore, 'mentorAssignments')),
      getDocs(collection(this.firestore, 'adminMentors')),
      getDocs(query(collection(this.firestore, 'users'), where('role', 'in', ['admin', 'mentee']))),
      getDocs(collection(this.firestore, 'matches'))
    ]);
    const usersById = new Map(usersSnapshot.docs.map(document => [document.id, document.data()]));
    const adminUserIds = new Set(
      usersSnapshot.docs
        .filter(document => document.data()['role'] === 'admin')
        .map(document => document.id)
    );
    const mentees = menteesSnapshot.docs
      .map(document => ({ id: document.id, ...document.data() } as AdminMentee))
      .filter(mentee => !adminUserIds.has(mentee.id));
    const assignments = assignmentsSnapshot.docs
      .map(document => ({ ...document.data(), id: document.id } as MentorAssignment));
    const assignmentKeysByMentee = new Map<string, string[]>();
    for (const assignment of assignments) {
      const keys = assignmentKeysByMentee.get(assignment.menteeUid) ?? [];
      keys.push(assignment.id);
      assignmentKeysByMentee.set(assignment.menteeUid, keys);
    }
    const mentors = mentorsSnapshot.docs
      .map(document => ({ id: document.id, ...document.data() } as AdminMentor));
    const matches = matchesSnapshot.docs.map(document => ({ ...document.data(), id: document.id } as Match));
    const menteesById = new Map(mentees.map(mentee => [mentee.id, mentee]));
    const activeMatchCounts = new Map<string, number>();
    const activeMatchCountsByCohort = new Map<string, Map<string | null, number>>();
    matches.forEach(match => {
      if (match.mentorKey && !adminUserIds.has(match.menteeId)) {
        activeMatchCounts.set(match.mentorKey, (activeMatchCounts.get(match.mentorKey) ?? 0) + 1);
        const mentee = menteesById.get(match.menteeId);
        if (mentee) {
          const cohort = normalizeAdminCohort(mentee.cohort);
          const counts = activeMatchCountsByCohort.get(match.mentorKey) ?? new Map<string | null, number>();
          counts.set(cohort, (counts.get(cohort) ?? 0) + 1);
          activeMatchCountsByCohort.set(match.mentorKey, counts);
        }
      }
    });
    const mentorsByKey = new Map(mentors.map(mentor => [mentor.id, mentor]));
    // Keep assigned/selected mentors visible even if an import replaced their matches.
    const visibleMentorKeys = new Set([
      ...activeMatchCounts.keys(),
      ...assignments.map(assignment => assignment.id),
      ...mentees.flatMap(mentee => mentee.selectedMentorKey ? [mentee.selectedMentorKey] : [])
    ]);
    const assignmentsByMentorKey = new Map(assignments.map(assignment => [assignment.id, assignment]));
    const selectedMenteesByMentorKey = new Map(mentees
      .filter(mentee => mentee.selectedMentorKey)
      .map(mentee => [mentee.selectedMentorKey!, mentee]));
    const selectedCount = mentees.filter(mentee => mentee.selectedMentorKey !== undefined).length;
    const rows = [...mentees]
      .sort((a, b) => this.getMenteeName(a).localeCompare(this.getMenteeName(b)))
      .map((mentee): AdminMenteeRow => {
        const mentor = mentee.selectedMentorKey
          ? mentorsByKey.get(mentee.selectedMentorKey)
          : undefined;

        return {
          ...mentee,
          mentorName: mentor?.mentorFullName ?? null,
          mentorEmail: mentor?.mentorEmail ?? null,
          lastLoginAt: usersById.get(mentee.id)?.['lastLoginAt'],
          firstLoginAt: usersById.get(mentee.id)?.['firstLoginAt'],
          assignedMentorKeys: assignmentKeysByMentee.get(mentee.id) ?? [],
          selectionStatus: mentee.selectedMentorKey !== undefined ? 'selected' : 'waiting'
        };
      });
    const mentorRows = [...visibleMentorKeys]
      .map(id => mentorsByKey.get(id) ?? { id })
      .sort((a, b) => (a.mentorFullName ?? '').localeCompare(b.mentorFullName ?? ''))
      .map((mentor): AdminMentorRow => {
        const assignment = assignmentsByMentorKey.get(mentor.id);
        const selectedMentee = selectedMenteesByMentorKey.get(mentor.id);
        const assignedMentee = assignment ? menteesById.get(assignment.menteeUid) : selectedMentee;

        return {
          ...mentor,
          activeMatchCount: activeMatchCounts.get(mentor.id) ?? 0,
          activeMatchCountsByCohort: activeMatchCountsByCohort.get(mentor.id) ?? new Map(),
          assignmentStatus: assignment || selectedMentee ? 'assigned' : 'available',
          assignedMenteeUid: assignment?.menteeUid ?? selectedMentee?.id ?? null,
          connectedMenteeUid: assignment?.assignedAt instanceof Timestamp
            && assignment.portalAssignmentAt instanceof Timestamp
            && assignment.portalAssignmentAt.isEqual(assignment.assignedAt)
            && assignment.portalMenteeUid === assignment.menteeUid
            && assignment.firstPortalAccessAt instanceof Timestamp
            ? assignment.menteeUid : undefined,
          assignedMenteeName: assignedMentee ? this.getMenteeName(assignedMentee) : null,
          assignedMenteeEmail: assignedMentee?.email ?? null,
          invitationId: assignment?.invitationId,
          invitationState: assignment?.invitationState,
          invitationApprovedAt: assignment?.invitationApprovedAt,
          invitationUpdatedAt: assignment?.invitationUpdatedAt,
          firstInvitedAt: assignment?.firstInvitedAt,
          invitedAt: assignment?.invitedAt,
          assignedAt: assignment?.assignedAt ?? selectedMentee?.selectedAt
        };
      });
    const recentSelections = rows
      .filter(row => row.selectionStatus === 'selected')
      .sort((a, b) => this.getTimestampMillis(b.selectedAt) - this.getTimestampMillis(a.selectedAt))
      .slice(0, 5);

    // Reuse this snapshot for on-demand match details instead of reading them twice.
    this.cachedMatches = matches;
    return {
      totalMentees: mentees.length,
      selectedCount,
      waitingCount: mentees.length - selectedCount,
      assignedMentorsCount: assignments.length,
      selectionPercentage: mentees.length ? Math.round((selectedCount / mentees.length) * 100) : 0,
      neverLoggedInCount: rows.filter(row => !row.lastLoginAt).length,
      rows,
      mentorRows,
      recentSelections
    };
  }

  async getTopMatches(
    menteeUid: string,
    mentorRows: ReadonlyArray<AdminMentorRow>
  ): Promise<{
    topMatches: AdminTopMatch[];
    matchDetailsById: Map<string, Pick<Match, 'reasons' | 'matchedAreas'>>;
  }> {
    const menteeMatches = this.cachedMatches !== null
      ? this.cachedMatches.filter(match => match.menteeId === menteeUid)
      : (await getDocs(query(
          collection(this.firestore, 'matches'),
          where('menteeId', '==', menteeUid)
        ))).docs.map(document => ({ ...document.data(), id: document.id } as Match));
    const mentorsByKey = new Map(mentorRows.map(mentor => [mentor.id, mentor]));

    const matches = [...menteeMatches] as (Match & { id: string })[];
    const topMatches = matches
      .sort((left, right) => left.rank - right.rank)
      .slice(0, 5);

    return {
      topMatches: topMatches.map((match): AdminTopMatch => {
        const mentor = mentorsByKey.get(match.mentorKey);
        const assignedMenteeUid = mentor?.assignedMenteeUid;

        return {
          id: match.id,
          mentorKey: match.mentorKey,
          rank: match.rank,
          mentorFullName: mentor?.mentorFullName ?? null,
          mentorEmail: mentor?.mentorEmail ?? null,
          matchScore: match.matchScore,
          decision: match.decision,
          isSelected: match.decision === 'selected',
          isUnavailable: Boolean(assignedMenteeUid && assignedMenteeUid !== menteeUid)
        };
      }),
      matchDetailsById: new Map(topMatches.map(match => [match.id, {
        reasons: match.reasons,
        matchedAreas: match.matchedAreas
      }]))
    };
  }

  async updateTopMatchStatus(
    menteeUid: string,
    match: Pick<AdminTopMatch, 'id' | 'mentorKey' | 'rank'>,
    status: 'available' | 'notInterested' | 'selected'
  ): Promise<void> {
    const matchRef = doc(this.firestore, 'matches', match.id);

    if (status !== 'selected') {
      const decision = status === 'available' ? 'pending' : 'passed';
      await updateDoc(matchRef, { decision });
      this.updateCachedMatchDecision(match.id, decision);
      return;
    }

    const menteeRef = doc(this.firestore, 'mentees', menteeUid);
    const assignmentRef = doc(this.firestore, 'mentorAssignments', match.mentorKey);

    await runTransaction(this.firestore, async transaction => {
      const [matchSnapshot, menteeSnapshot, assignmentSnapshot] = await Promise.all([
        transaction.get(matchRef),
        transaction.get(menteeRef),
        transaction.get(assignmentRef)
      ]);
      const storedMatch = matchSnapshot.data() as Pick<Match, 'menteeId' | 'mentorKey'> | undefined;
      const mentee = menteeSnapshot.data() as AdminMentee | undefined;

      if (!storedMatch || storedMatch.menteeId !== menteeUid || storedMatch.mentorKey !== match.mentorKey) {
        throw new Error('The match no longer belongs to this mentee.');
      }

      if (mentee?.selectedMentorKey) {
        throw new Error('This mentee already has a selected mentor.');
      }

      if (assignmentSnapshot.exists()) {
        throw new Error('This mentor is already assigned.');
      }

      const selectedAt = serverTimestamp();
      transaction.set(assignmentRef, { menteeUid, assignedAt: selectedAt });
      transaction.update(menteeRef, {
        selectedMatchId: match.id,
        selectedMentorKey: match.mentorKey,
        selectedMentorRank: match.rank,
        selectedAt,
        ...(mentee && 'firstSelectionAt' in mentee ? {} : { firstSelectionAt: selectedAt })
      });
      transaction.update(matchRef, { decision: 'selected' });
    });
    this.updateCachedMatchDecision(match.id, 'selected');
  }

  async removeMatch(
    menteeUid: string,
    match: Pick<AdminTopMatch, 'id' | 'mentorKey'>
  ): Promise<void> {
    const matchRef = doc(this.firestore, 'matches', match.id);
    const menteeRef = doc(this.firestore, 'mentees', menteeUid);
    const assignmentRef = doc(this.firestore, 'mentorAssignments', match.mentorKey);

    await runTransaction(this.firestore, async transaction => {
      const [matchSnapshot, menteeSnapshot, assignmentSnapshot] = await Promise.all([
        transaction.get(matchRef),
        transaction.get(menteeRef),
        transaction.get(assignmentRef)
      ]);
      const storedMatch = matchSnapshot.data() as Pick<Match, 'menteeId' | 'mentorKey' | 'decision'> | undefined;
      const mentee = menteeSnapshot.data() as Pick<AdminMentee, 'selectedMatchId' | 'selectedMentorKey'> | undefined;

      if (!storedMatch || storedMatch.menteeId !== menteeUid || storedMatch.mentorKey !== match.mentorKey) {
        throw new Error('The match has changed or no longer belongs to this mentee. Refresh and try again.');
      }

      if (!mentee) {
        throw new Error('This mentee no longer exists. Refresh and try again.');
      }

      if (
        storedMatch.decision === 'selected'
        || mentee.selectedMatchId === match.id
        || mentee.selectedMentorKey === match.mentorKey
        || assignmentSnapshot.exists()
      ) {
        throw new Error('Cannot remove this match: the mentor is already selected or assigned. Clear the selection or assignment first.');
      }

      // Only the match is deleted. The transaction retries if selection changes.
      transaction.delete(matchRef);
    }).catch((error: unknown) => {
      if ((error as { code?: string })?.code === 'permission-denied') {
        throw new Error('Firestore denied match removal. Confirm your admin role and that the updated Firestore rules are deployed. No records were deleted.');
      }
      throw error;
    });
    if (this.cachedMatches) {
      this.cachedMatches = this.cachedMatches.filter(item => item.id !== match.id);
    }
  }

  async clearTopMatchSelection(
    menteeUid: string,
    match: Pick<AdminTopMatch, 'id' | 'mentorKey'>
  ): Promise<void> {
    const matchRef = doc(this.firestore, 'matches', match.id);
    const menteeRef = doc(this.firestore, 'mentees', menteeUid);
    const assignmentRef = doc(this.firestore, 'mentorAssignments', match.mentorKey);

    await runTransaction(this.firestore, async transaction => {
      const [matchSnapshot, menteeSnapshot, assignmentSnapshot] = await Promise.all([
        transaction.get(matchRef),
        transaction.get(menteeRef),
        transaction.get(assignmentRef)
      ]);
      const storedMatch = matchSnapshot.data() as Pick<Match, 'menteeId' | 'mentorKey' | 'decision'> | undefined;
      const mentee = menteeSnapshot.data() as Pick<AdminMentee, 'selectedMatchId' | 'selectedMentorKey'> | undefined;
      const assignment = assignmentSnapshot.data() as Pick<MentorAssignment, 'menteeUid'> | undefined;

      if (
        !storedMatch
        || storedMatch.menteeId !== menteeUid
        || storedMatch.mentorKey !== match.mentorKey
        || storedMatch.decision !== 'selected'
        || mentee?.selectedMatchId !== match.id
        || mentee?.selectedMentorKey !== match.mentorKey
        || assignment?.menteeUid !== menteeUid
      ) {
        throw new Error('The current selection has changed. Refresh and try again.');
      }

      transaction.delete(assignmentRef);
      transaction.update(menteeRef, {
        selectedMatchId: deleteField(),
        selectedMentorKey: deleteField(),
        selectedMentorRank: deleteField(),
        selectedAt: deleteField()
      });
      transaction.update(matchRef, { decision: 'pending' });
    });
    this.updateCachedMatchDecision(match.id, 'pending');
  }

  private updateCachedMatchDecision(matchId: string, decision: Match['decision']): void {
    const match = this.cachedMatches?.find(item => item.id === matchId);
    if (match) {
      match.decision = decision;
    }
  }

  getMenteeName(mentee: AdminMentee): string {
    return `${mentee.firstName ?? ''} ${mentee.lastName ?? ''}`.trim() || mentee.email;
  }

  private getTimestampMillis(value: unknown): number {
    if (!value || typeof value !== 'object' || !('toDate' in value)) {
      return 0;
    }

    const date = (value as { toDate: () => Date }).toDate();

    return Number.isNaN(date.getTime()) ? 0 : date.getTime();
  }
}
