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
import { Match, matchBelongsTo, matchDetails } from '../models/match.model';

import { canonicalMentee, profileText, type MenteeAccount, type RoleProfile } from '../models/mentee.model';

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

  async setAssignmentAccess(key: string, menteeUid: string, assignedAt: unknown,
    state: 'approved' | 'revoked', operatorUid: string): Promise<void> {
    const ref = doc(this.firestore, 'mentorAssignments', key);
    await runTransaction(this.firestore, async transaction => {
      const assignment = await transaction.get(ref);
      const stamp = assignment.get('assignedAt');
      if (!(stamp instanceof Timestamp) || !(assignedAt instanceof Timestamp) || !stamp.isEqual(assignedAt)
          || assignment.get('menteeUid') !== menteeUid) {
        throw new Error('The assignment changed. Refresh and try again.');
      }
      const matchId = assignment.get('matchId');
      const mentorUid = assignment.get('mentorUid');
      if (typeof matchId !== 'string' || typeof mentorUid !== 'string') {
        throw new Error('Reconcile the assignment before changing access.');
      }
      transaction.update(ref, { accessState: state, accessChangedBy: operatorUid, accessChangedAt: serverTimestamp(),
        accessFor: { assignedAt: stamp, matchId, mentorUid, menteeUid } });
    });
  }

  async queueInvitation(
    uid: string,
    mentee: AdminMenteeRow,
    mentor: AdminMentorRow,
    resendOf?: string
  ): Promise<string> {
    const assignedAt = mentor.assignedAt;
    const recipient = mentee.mentorEmail;
    if (!this.isLocalOperatorUI() || !(assignedAt instanceof Timestamp) || !recipient || !mentor.mentorUid) {
      throw new Error('Refresh and check the assignment and invitation recipient.');
    }
    const job = doc(collection(this.firestore, 'invitations'));
    await runTransaction(this.firestore, async transaction => {
      const assignmentRef = doc(this.firestore, 'mentorAssignments', mentor.id);
      const assignment = await transaction.get(assignmentRef);
      const currentAt: unknown = assignment.get('assignedAt');
      if (assignment.get('accessState') !== 'approved' || assignment.get('mentorUid') !== mentor.mentorUid || assignment.get('menteeUid') !== mentee.id || !(currentAt instanceof Timestamp) || !currentAt.isEqual(assignedAt)) {
        throw new Error('The active assignment changed. Refresh and try again.');
      }
      const now = serverTimestamp();
      transaction.set(job, {
        kind: 'mentor', dispatchable: true, mentorKey: mentor.id, menteeUid: mentee.id, assignedAt, recipient,
        approvedBy: uid, approvedAt: now, state: 'approved', ...(resendOf ? { resendOf } : {})
      });
      transaction.update(assignmentRef, {
        invitationId: job.id, invitationState: 'approved', invitationApprovedAt: now
      });
    });
    return job.id;
  }

  async getDashboard(): Promise<AdminDashboard> {
    const [assignmentsSnapshot, usersSnapshot, matchesSnapshot] = await Promise.all([
      getDocs(collection(this.firestore, 'mentorAssignments')),
      getDocs(query(collection(this.firestore, 'users'), where('role', 'in', ['admin', 'mentee', 'mentor']))),
      getDocs(collection(this.firestore, 'matches'))
    ]);
    const usersById = new Map(usersSnapshot.docs.map(document => [document.id, document.data()]));
    const adminUserIds = new Set(
      usersSnapshot.docs
        .filter(document => document.data()['role'] === 'admin')
        .map(document => document.id)
    );
    const menteeUsers = usersSnapshot.docs.filter(document => document.get('role') === 'mentee');
    const assignments = assignmentsSnapshot.docs
      .map(document => ({ ...document.data(), id: document.id } as MentorAssignment));
    const assignmentKeysByMentee = new Map<string, string[]>();
    for (const assignment of assignments) {
      const keys = assignmentKeysByMentee.get(assignment.menteeUid) ?? [];
      keys.push(assignment.id);
      assignmentKeysByMentee.set(assignment.menteeUid, keys);
    }
    const matches = matchesSnapshot.docs.map(document => ({ ...document.data(), id: document.id } as Match));
    const mentorUids = new Map<string, Set<string>>();
    for (const user of usersSnapshot.docs) {
      const key = user.get('mentorKey');
      if (user.get('role') !== 'mentor' || typeof key !== 'string' || !key) continue;
      const uids = mentorUids.get(key) ?? new Set<string>();
      uids.add(user.id);
      mentorUids.set(key, uids);
    }
    for (const item of [...matches.map(match => ({ ...match, id: match.mentorKey })), ...assignments]) {
      if (!item.mentorUid) continue;
      const uids = mentorUids.get(item.id) ?? new Set<string>();
      uids.add(item.mentorUid);
      mentorUids.set(item.id, uids);
    }
    const [menteeProfiles, mentorProfiles] = await Promise.all([
      this.readRoleProfiles('menteeProfiles', menteeUsers.map(mentee => mentee.id)),
      this.readRoleProfiles('mentorProfiles', [
        ...assignments.flatMap(assignment => assignment.mentorUid ? [assignment.mentorUid] : []),
        ...[...mentorUids.values()].flatMap(uids => uids.size === 1 ? [...uids] : [])
      ])
    ]);
    const mentees = menteeUsers.map(user => ({
      ...canonicalMentee(user.data() as MenteeAccount, menteeProfiles.get(user.id)),
      id: user.id
    }));
    const menteesById = new Map(mentees.map(mentee => [mentee.id, mentee]));
    const activeMatchCounts = new Map<string, number>();
    const activeMatchCountsByCohort = new Map<string, Map<string | null, number>>();
    matches.forEach(match => {
      if (match.mentorKey && matchBelongsTo(match, match.menteeUid) && !adminUserIds.has(match.menteeUid)) {
        activeMatchCounts.set(match.mentorKey, (activeMatchCounts.get(match.mentorKey) ?? 0) + 1);
        const mentee = menteesById.get(match.menteeUid);
        if (mentee) {
          const cohort = normalizeAdminCohort(mentee.cohort);
          const counts = activeMatchCountsByCohort.get(match.mentorKey) ?? new Map<string | null, number>();
          counts.set(cohort, (counts.get(cohort) ?? 0) + 1);
          activeMatchCountsByCohort.set(match.mentorKey, counts);
        }
      }
    });
    const assignmentsByMentorKey = new Map(assignments.map(assignment => [assignment.id, assignment]));
    const mentorsByKey = new Map<string, AdminMentor>([...mentorUids].map(([key, uids]) => {
      const uid = uids.size === 1 ? [...uids][0] : undefined;
      const account = uid ? usersById.get(uid) : undefined;
      const mentorUid = account?.['role'] === 'mentor' && account['mentorKey'] === key ? uid : undefined;
      const canonical = mentorUid ? mentorProfiles.get(mentorUid) : undefined;
      const email = mentorUid ? account?.['email'] : undefined;
      return [key, { id: key, mentorUid, mentorEmail: typeof email === 'string' && email ? email : undefined,
        mentorFullName: profileText(canonical?.displayName) }];
    }));
    const matchesById = new Map(matches.map(match => [match.id, match]));
    const selectionLocks = new Map<string, Set<string>>();
    function reserveMentor(key: string | undefined, uid: string): void {
      if (!key) return;
      const owners = selectionLocks.get(key) ?? new Set<string>();
      owners.add(uid);
      selectionLocks.set(key, owners);
    }
    for (const mentee of mentees) {
      reserveMentor(mentee.selectedMentorKey, mentee.id);
      const match = mentee.selectedMatchId ? matchesById.get(mentee.selectedMatchId) : undefined;
      if (match && matchBelongsTo(match, mentee.id)) reserveMentor(match.mentorKey, mentee.id);
    }
    for (const match of matches) {
      if (match.decision === 'selected' && !adminUserIds.has(match.menteeUid)) reserveMentor(match.mentorKey, match.menteeUid);
    }
    const visibleMentorKeys = new Set([...activeMatchCounts.keys(), ...assignmentsByMentorKey.keys(), ...selectionLocks.keys()]);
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
        const matchId = assignment?.matchId
          ?? (mentorKey === mentee.selectedMentorKey ? mentee.selectedMatchId : undefined);
        const candidate = matchId ? matchesById.get(matchId) : undefined;
        const selectedMatch = candidate && matchBelongsTo(candidate, mentee.id) && candidate.mentorKey === mentorKey
          ? candidate : undefined;

        return {
          ...mentee,
          selectedMentorKey: mentorKey,
          selectedMatchId: matchId,
          selectedMentorRank: selectedMatch?.rank,
          selectedAt: assignment?.assignedAt,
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
        const selectionMenteeUids = [...(selectionLocks.get(mentor.id) ?? [])];
        const assignedMenteeUid = assignment?.menteeUid
          ?? (selectionMenteeUids.length === 1 ? selectionMenteeUids[0] : null);
        const assignedMentee = assignedMenteeUid ? menteesById.get(assignedMenteeUid) : undefined;

        return {
          ...mentor,
          activeMatchCount: activeMatchCounts.get(mentor.id) ?? 0,
          activeMatchCountsByCohort: activeMatchCountsByCohort.get(mentor.id) ?? new Map(),
          assignmentStatus: assignment || selectionMenteeUids.length ? 'assigned' : 'available',
          assignedMenteeUid,
          selectionMenteeUids,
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
          assignedAt: assignment?.assignedAt,
          accessState: assignment?.accessState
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
      ? this.cachedMatches.filter(match => match.menteeUid === menteeUid)
      : (await getDocs(query(
          collection(this.firestore, 'matches'),
          where('menteeUid', '==', menteeUid)
        ))).docs.map(document => ({ ...document.data(), id: document.id } as Match));
    const mentorsByKey = new Map(mentorRows.map(mentor => [mentor.id, mentor]));

    const matches = menteeMatches.filter(match => matchBelongsTo(match, menteeUid)) as (Match & { id: string })[];
    const topMatches = matches
      .sort((left, right) => left.rank - right.rank)
      .slice(0, 5);

    const details = await Promise.all(topMatches.map(async match => {
      const snapshot = await getDocFromServer(doc(this.firestore, 'matches', match.id, 'menteeView', 'details'));
      return [match.id, snapshot.exists() ? matchDetails(snapshot.data())
        : { reasons: match.reasons, matchedAreas: match.matchedAreas }] as const;
    }));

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
      matchDetailsById: new Map(details)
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

    const userRef = doc(this.firestore, 'users', menteeUid);
    const assignmentRef = doc(this.firestore, 'mentorAssignments', match.mentorKey);

    const [currentAssignments, selections, mentorMatches] = await Promise.all([
      getDocsFromServer(query(collection(this.firestore, 'mentorAssignments'), where('menteeUid', '==', menteeUid), limit(1))),
      getDocsFromServer(query(collection(this.firestore, 'users'), where('role', '==', 'mentee'))),
      getDocsFromServer(query(collection(this.firestore, 'matches'), where('mentorKey', '==', match.mentorKey)))
    ]);
    if (!currentAssignments.empty) throw new Error('This mentee already has an assigned mentor.');
    const matchIds = new Set(mentorMatches.docs.map(document => document.id));
    if (mentorMatches.docs.some(document => document.get('decision') === 'selected')
        || selections.docs.some(document => document.get('selection.mentorKey') === match.mentorKey
          || matchIds.has(document.get('selection.matchId')))) {
      throw new Error('This mentor has a saved selection that must be reconciled first.');
    }

    await runTransaction(this.firestore, async transaction => {
      const [matchSnapshot, assignmentSnapshot, userSnapshot] = await Promise.all([
        transaction.get(matchRef),
        transaction.get(assignmentRef),
        transaction.get(userRef)
      ]);
      const storedMatch = matchSnapshot.data() as Pick<Match, 'menteeUid' | 'mentorUid' | 'mentorKey' | 'rank' | 'decision'> | undefined;

      if (!storedMatch || !matchBelongsTo(storedMatch, menteeUid) || storedMatch.mentorKey !== match.mentorKey) {
        throw new Error('The match no longer belongs to this mentee.');
      }

      if (userSnapshot.get('selection') !== undefined || storedMatch.decision === 'selected') {
        throw new Error('This mentee already has a selected mentor.');
      }

      if (assignmentSnapshot.exists()) {
        throw new Error('This mentor is already assigned.');
      }

      const selectedAt = serverTimestamp();
      transaction.set(assignmentRef, { menteeUid, assignedAt: selectedAt, matchId: match.id,
        ...(storedMatch.mentorUid ? { mentorUid: storedMatch.mentorUid } : {}) });
      transaction.update(userRef, {
        selection: { matchId: match.id, mentorKey: match.mentorKey },
        ...(userSnapshot.get('firstSelectionAt') === undefined ? { firstSelectionAt: selectedAt } : {})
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
    const userRef = doc(this.firestore, 'users', menteeUid);
    const assignmentRef = doc(this.firestore, 'mentorAssignments', match.mentorKey);

    await runTransaction(this.firestore, async transaction => {
      const [matchSnapshot, assignmentSnapshot, userSnapshot] = await Promise.all([
        transaction.get(matchRef),
        transaction.get(assignmentRef),
        transaction.get(userRef)
      ]);
      const storedMatch = matchSnapshot.data() as Pick<Match, 'menteeUid' | 'mentorKey' | 'decision'> | undefined;

      if (!storedMatch || !matchBelongsTo(storedMatch, menteeUid) || storedMatch.mentorKey !== match.mentorKey) {
        throw new Error('The match has changed or no longer belongs to this mentee. Refresh and try again.');
      }

      if (!userSnapshot.exists()) {
        throw new Error('This mentee no longer exists. Refresh and try again.');
      }

      const lock = userSnapshot.get('selection');
      if (
        lock?.matchId === match.id || lock?.mentorKey === match.mentorKey
        || storedMatch.decision === 'selected'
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
    const userRef = doc(this.firestore, 'users', menteeUid);
    const assignmentRef = doc(this.firestore, 'mentorAssignments', match.mentorKey);

    await runTransaction(this.firestore, async transaction => {
      const [matchSnapshot, assignmentSnapshot, userSnapshot] = await Promise.all([
        transaction.get(matchRef),
        transaction.get(assignmentRef),
        transaction.get(userRef)
      ]);
      const storedMatch = matchSnapshot.data() as Pick<Match, 'menteeUid' | 'mentorKey' | 'decision'> | undefined;
      const assignment = assignmentSnapshot.data() as Pick<MentorAssignment, 'menteeUid' | 'matchId'> | undefined;

      const lock = userSnapshot.get('selection');

      if (
        (lock?.matchId !== match.id || lock?.mentorKey !== match.mentorKey)
        || !storedMatch
        || !matchBelongsTo(storedMatch, menteeUid)
        || storedMatch.mentorKey !== match.mentorKey
        || storedMatch.decision !== 'selected'
        || assignment?.menteeUid !== menteeUid
        || (assignment.matchId !== undefined && assignment.matchId !== match.id)
      ) {
        throw new Error('The current selection has changed. Refresh and try again.');
      }

      transaction.delete(assignmentRef);
      transaction.update(userRef, { selection: deleteField() });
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
