import { Injectable, inject } from '@angular/core';
import {
  Firestore,
  Timestamp,
  collection,
  deleteField,
  doc,
  getDocs,
  getDocFromServer,
  getDocsFromServer,
  limit,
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
import { Match, matchBelongsTo } from '../models/match.model';

import { mergeMenteeProfile, profileText, type RoleProfile } from '../models/mentee.model';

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
      const assignmentRef = doc(this.firestore, 'mentorAssignments', mentor.id);
      const [profile, assignment] = await Promise.all([transaction.get(profileRef), transaction.get(assignmentRef)]);
      const currentAt: unknown = assignment.get('assignedAt');
      if (assignment.get('menteeUid') !== mentee.id || !(currentAt instanceof Timestamp) || !currentAt.isEqual(assignedAt)) {
        throw new Error('The active assignment changed. Refresh and try again.');
      }
      const prior: unknown = profile.get('assignedAt');
      const now = serverTimestamp();
      if (profile.get('menteeUid') !== mentee.id || !(prior instanceof Timestamp) || !prior.isEqual(assignedAt)) {
        // Only the existing account name may be copied. Never fall back to the login email.
        const legacy = await transaction.get(doc(this.firestore, 'mentees', mentee.id));
        const displayName = [legacy.get('firstName'), legacy.get('lastName')].filter(Boolean).join(' ');
        if (!displayName.trim() || displayName.includes('@')) throw new Error('The mentee has no shareable display name.');
        transaction.set(profileRef, { displayName, menteeUid: mentee.id, assignedAt, approvedAt: now });
      }
      transaction.set(job, {
        mentorKey: mentor.id, menteeUid: mentee.id, assignedAt, recipient,
        approvedBy: uid, approvedAt: now, state: 'approved', ...(resendOf ? { resendOf } : {})
      });
      transaction.update(assignmentRef, {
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
    const legacyMentees = menteesSnapshot.docs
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
    const mentorUids = new Map<string, Set<string>>();
    for (const item of [...matches.map(match => ({ ...match, id: match.mentorKey })), ...assignments]) {
      if (!item.mentorUid) continue;
      const uids = mentorUids.get(item.id) ?? new Set<string>();
      uids.add(item.mentorUid);
      mentorUids.set(item.id, uids);
    }
    const [menteeProfiles, mentorProfiles] = await Promise.all([
      this.readRoleProfiles('menteeProfiles', legacyMentees.map(mentee => mentee.id)),
      this.readRoleProfiles('mentorProfiles', [
        ...assignments.flatMap(assignment => assignment.mentorUid ? [assignment.mentorUid] : []),
        ...[...mentorUids.values()].flatMap(uids => uids.size === 1 ? [...uids] : [])
      ])
    ]);
    const mentees = legacyMentees.map(mentee => ({
      ...mergeMenteeProfile(mentee, menteeProfiles.get(mentee.id)),
      id: mentee.id,
      email: profileText(usersById.get(mentee.id)?.['email']) ?? mentee.email
    }));
    const menteesById = new Map(mentees.map(mentee => [mentee.id, mentee]));
    const activeMatchCounts = new Map<string, number>();
    const activeMatchCountsByCohort = new Map<string, Map<string | null, number>>();
    matches.forEach(match => {
      if (match.mentorKey && matchBelongsTo(match, match.menteeId) && !adminUserIds.has(match.menteeId)) {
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
    const assignmentsByMentorKey = new Map(assignments.map(assignment => [assignment.id, assignment]));
    const mentorsByKey = new Map<string, AdminMentor>(mentors.map(mentor => {
      const uids = mentorUids.get(mentor.id);
      const mentorUid = assignmentsByMentorKey.get(mentor.id)?.mentorUid ?? (uids?.size === 1 ? [...uids][0] : undefined);
      const canonical = mentorUid ? mentorProfiles.get(mentorUid) : undefined;
      return [mentor.id, { ...mentor, mentorUid,
        mentorFullName: profileText(canonical?.displayName) ?? mentor.mentorFullName }];
    }));
    const matchesById = new Map(matches.map(match => [match.id, match]));
    const legacyLocks = new Map<string, Set<string>>();
    function reserveMentor(key: string | undefined, uid: string): void {
      if (!key) return;
      const owners = legacyLocks.get(key) ?? new Set<string>();
      owners.add(uid);
      legacyLocks.set(key, owners);
    }
    for (const mentee of mentees) {
      reserveMentor(mentee.selectedMentorKey, mentee.id);
      const match = mentee.selectedMatchId ? matchesById.get(mentee.selectedMatchId) : undefined;
      if (match && matchBelongsTo(match, mentee.id)) reserveMentor(match.mentorKey, mentee.id);
    }
    for (const match of matches) {
      if (match.decision === 'selected' && !adminUserIds.has(match.menteeId)) reserveMentor(match.mentorKey, match.menteeId);
    }
    const visibleMentorKeys = new Set([...activeMatchCounts.keys(), ...assignmentsByMentorKey.keys(), ...legacyLocks.keys()]);
    const selectedCount = mentees.filter(mentee =>
      assignmentKeysByMentee.has(mentee.id) || !!mentee.selectedMentorKey).length;
    const rows = [...mentees]
      .sort((a, b) => this.getMenteeName(a).localeCompare(this.getMenteeName(b)))
      .map((mentee): AdminMenteeRow => {
        const assignedMentorKeys = assignmentKeysByMentee.get(mentee.id) ?? [];
        const activeKey = assignedMentorKeys.find(key => key === mentee.selectedMentorKey) ?? assignedMentorKeys[0];
        const assignment = activeKey ? assignmentsByMentorKey.get(activeKey) : undefined;
        const mentorKey = activeKey ?? mentee.selectedMentorKey;
        const mentor = mentorKey ? mentorsByKey.get(mentorKey) : undefined;
        const candidate = assignment?.matchId ? matchesById.get(assignment.matchId) : undefined;
        const selectedMatch = candidate && matchBelongsTo(candidate, mentee.id) && candidate.mentorKey === activeKey
          ? candidate : undefined;

        return {
          ...mentee,
          selectedMentorKey: mentorKey,
          selectedMatchId: assignment?.matchId ?? (activeKey && activeKey !== mentee.selectedMentorKey ? undefined : mentee.selectedMatchId),
          selectedMentorRank: selectedMatch?.rank ?? (activeKey && activeKey !== mentee.selectedMentorKey ? undefined : mentee.selectedMentorRank),
          selectedAt: assignment?.assignedAt ?? (activeKey && activeKey !== mentee.selectedMentorKey ? undefined : mentee.selectedAt),
          mentorName: mentor?.mentorFullName ?? null,
          mentorEmail: mentor?.mentorEmail ?? null,
          lastLoginAt: usersById.get(mentee.id)?.['lastLoginAt'],
          firstLoginAt: usersById.get(mentee.id)?.['firstLoginAt'],
          assignedMentorKeys,
          selectionStatus: mentorKey ? 'selected' : 'waiting'
        };
      });
    const mentorRows = [...visibleMentorKeys]
      .map(id => mentorsByKey.get(id) ?? { id })
      .sort((a, b) => (profileText(a.mentorFullName) ?? a.id).localeCompare(profileText(b.mentorFullName) ?? b.id))
      .map((mentor): AdminMentorRow => {
        const assignment = assignmentsByMentorKey.get(mentor.id);
        const legacySelectionMenteeUids = [...(legacyLocks.get(mentor.id) ?? [])];
        const assignedMenteeUid = assignment?.menteeUid
          ?? (legacySelectionMenteeUids.length === 1 ? legacySelectionMenteeUids[0] : null);
        const assignedMentee = assignedMenteeUid ? menteesById.get(assignedMenteeUid) : undefined;

        return {
          ...mentor,
          activeMatchCount: activeMatchCounts.get(mentor.id) ?? 0,
          activeMatchCountsByCohort: activeMatchCountsByCohort.get(mentor.id) ?? new Map(),
          assignmentStatus: assignment || legacySelectionMenteeUids.length ? 'assigned' : 'available',
          assignedMenteeUid,
          legacySelectionMenteeUids,
          assignedMatchId: assignment?.matchId,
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
          assignedAt: assignment?.assignedAt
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

    const matches = menteeMatches.filter(match => matchBelongsTo(match, menteeUid)) as (Match & { id: string })[];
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
          isSelected: mentor?.assignedMatchId
            ? mentor.assignedMatchId === match.id && assignedMenteeUid === menteeUid
            : match.decision === 'selected',
          isUnavailable: mentor?.assignmentStatus === 'assigned' && assignedMenteeUid !== menteeUid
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

    const [currentAssignments, legacySelections, mentorMatches] = await Promise.all([
      getDocsFromServer(query(collection(this.firestore, 'mentorAssignments'), where('menteeUid', '==', menteeUid), limit(1))),
      getDocsFromServer(query(collection(this.firestore, 'mentees'), where('selectedMentorKey', '==', match.mentorKey), limit(1))),
      getDocsFromServer(query(collection(this.firestore, 'matches'), where('mentorKey', '==', match.mentorKey)))
    ]);
    if (!currentAssignments.empty) throw new Error('This mentee already has an assigned mentor.');
    if (!legacySelections.empty || mentorMatches.docs.some(document => document.get('decision') === 'selected')) {
      throw new Error('This mentor has a saved selection that must be reconciled first.');
    }
    const matchIds = mentorMatches.docs.map(document => document.id);
    const selectedMatchPointers: ReturnType<typeof getDocsFromServer>[] = [];
    for (let index = 0; index < matchIds.length; index += 10) {
      selectedMatchPointers.push(getDocsFromServer(query(collection(this.firestore, 'mentees'),
        where('selectedMatchId', 'in', matchIds.slice(index, index + 10)), limit(1))));
    }
    if ((await Promise.all(selectedMatchPointers)).some(snapshot => !snapshot.empty)) {
      throw new Error('This mentor has a saved selection that must be reconciled first.');
    }

    await runTransaction(this.firestore, async transaction => {
      const [matchSnapshot, menteeSnapshot, assignmentSnapshot] = await Promise.all([
        transaction.get(matchRef),
        transaction.get(menteeRef),
        transaction.get(assignmentRef)
      ]);
      const storedMatch = matchSnapshot.data() as Pick<Match, 'menteeId' | 'menteeUid' | 'mentorUid' | 'mentorKey' | 'rank' | 'decision'> | undefined;
      const mentee = menteeSnapshot.data() as AdminMentee | undefined;

      if (!storedMatch || !matchBelongsTo(storedMatch, menteeUid) || storedMatch.mentorKey !== match.mentorKey) {
        throw new Error('The match no longer belongs to this mentee.');
      }

      if (mentee?.selectedMentorKey || mentee?.selectedMatchId || storedMatch.decision === 'selected') {
        throw new Error('This mentee already has a selected mentor.');
      }

      if (assignmentSnapshot.exists()) {
        throw new Error('This mentor is already assigned.');
      }

      const selectedAt = serverTimestamp();
      transaction.set(assignmentRef, { menteeUid, assignedAt: selectedAt, matchId: match.id,
        ...(storedMatch.mentorUid ? { mentorUid: storedMatch.mentorUid } : {}) });
      transaction.update(menteeRef, {
        selectedMatchId: match.id,
        selectedMentorKey: match.mentorKey,
        selectedMentorRank: storedMatch.rank,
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
      const storedMatch = matchSnapshot.data() as Pick<Match, 'menteeId' | 'menteeUid' | 'mentorKey' | 'decision'> | undefined;
      const mentee = menteeSnapshot.data() as Pick<AdminMentee, 'selectedMatchId' | 'selectedMentorKey'> | undefined;

      if (!storedMatch || !matchBelongsTo(storedMatch, menteeUid) || storedMatch.mentorKey !== match.mentorKey) {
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
      const storedMatch = matchSnapshot.data() as Pick<Match, 'menteeId' | 'menteeUid' | 'mentorKey' | 'decision'> | undefined;
      const mentee = menteeSnapshot.data() as Pick<AdminMentee, 'selectedMatchId' | 'selectedMentorKey'> | undefined;
      const assignment = assignmentSnapshot.data() as Pick<MentorAssignment, 'menteeUid' | 'matchId'> | undefined;

      if (
        !storedMatch
        || !matchBelongsTo(storedMatch, menteeUid)
        || storedMatch.mentorKey !== match.mentorKey
        || storedMatch.decision !== 'selected'
        || mentee?.selectedMatchId !== match.id
        || mentee?.selectedMentorKey !== match.mentorKey
        || assignment?.menteeUid !== menteeUid
        || (assignment.matchId !== undefined && assignment.matchId !== match.id)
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

  private async readRoleProfiles(collectionName: 'menteeProfiles' | 'mentorProfiles', ids: readonly string[]) {
    const profiles = new Map<string, RoleProfile>();
    await Promise.all([...new Set(ids)].map(async uid => {
      if (!uid || uid.includes('/')) return;
      try {
        const snapshot = await getDocFromServer(doc(this.firestore, collectionName, uid));
        const profile = snapshot.data() as RoleProfile | undefined;
        if (profile?.uid === uid) profiles.set(uid, profile);
      } catch (error) {
        if ((error as { code?: string })?.code !== 'permission-denied') throw error;
      }
    }));
    return profiles;
  }

  getMenteeName(mentee: AdminMentee): string {
    return profileText(mentee.displayName)
      ?? profileText([profileText(mentee.firstName), profileText(mentee.lastName)].filter(Boolean).join(' '))
      ?? profileText(mentee.email)
      ?? mentee.id;
  }

  private getTimestampMillis(value: unknown): number {
    if (!value || typeof value !== 'object' || !('toDate' in value)) {
      return 0;
    }

    const date = (value as { toDate: () => Date }).toDate();

    return Number.isNaN(date.getTime()) ? 0 : date.getTime();
  }
}
