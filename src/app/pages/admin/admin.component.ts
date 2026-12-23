import { Component, inject, OnInit, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';

import {
  AdminDashboard,
  AdminMentee,
  AdminMenteeRow,
  AdminMentorRow,
  AdminRelationshipRow,
  AdminTopMatch,
  RELATIONSHIP_STATUSES
} from '../../models/admin.model';
import { getRelationshipStatus, type RelationshipStatus } from '../../models/relationship-status.model';
import type { LegacyLocalizedField, Match } from '../../models/match.model';
import { AuthService } from '../../services/auth.service';
import { AdminService, normalizeAdminCohort } from '../../services/admin.service';
import { LanguageService } from '../../services/language.service';

type RecordDetails =
  | { kind: 'mentee'; row: AdminMenteeRow }
  | { kind: 'mentor'; row: AdminMentorRow }
  | { kind: 'relationship'; row: AdminRelationshipRow }
  | { kind: 'recommendation'; row: AdminTopMatch };

type MenteeSortKey = 'name' | 'status' | 'lastLoginAt' | 'selectedAt' | 'selectedRank' | 'createdAt';
type SortDirection = 'asc' | 'desc';
type MenteeFilter = 'all' | 'waiting' | 'selected' | 'neverLoggedIn';

const ADMIN_VIEWS = [
  { id: 'mentees', label: 'Mentees' },
  { id: 'mentors', label: 'Mentors' },
  { id: 'relationships', label: 'Relationships' }
] as const;
type AdminView = typeof ADMIN_VIEWS[number]['id'];

@Component({
  selector: 'app-admin',
  standalone: true,
  imports: [FormsModule, RouterLink],
  templateUrl: './admin.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: [
    './admin.component.scss',
    './admin-dashboard.scss',
    './admin-tables.scss',
    './admin-dialogs.scss'
  ]
})
export class AdminComponent implements OnInit {
  private readonly adminService = inject(AdminService);
  private readonly authService = inject(AuthService);
  private readonly router = inject(Router);
  readonly languageService = inject(LanguageService);

  invitationConfirmation: AdminRelationshipRow | null = null;
  invitationError = '';
  canApprove = false;
  approving = false;
  invitationNotice = '';

  dashboard: AdminDashboard | null = null;
  readonly views = ADMIN_VIEWS;
  readonly relationshipStatuses = RELATIONSHIP_STATUSES;
  readonly relationshipStatusKeys = Object.keys(RELATIONSHIP_STATUSES) as RelationshipStatus[];
  activeView: AdminView = 'mentees';
  searchTerm = '';
  cohortFilter: string | null | undefined;
  selectedFilter: MenteeFilter = 'all';
  mentorSearchTerm = '';
  mentorFilter: 'all' | 'available' | 'assigned' = 'all';
  relationshipSearchTerm = '';
  relationshipFilter: 'all' | RelationshipStatus = 'all';
  menteeSortKey: MenteeSortKey = 'name';
  menteeSortDirection: SortDirection = 'asc';
  copiedMentorEmail: string | null = null;
  isExporting = false;
  lastUpdated: Date | null = null;
  isLoading = true;
  loadFailed = false;
  expandedTop5MenteeId: string | null = null;
  details: RecordDetails | null = null;
  private readonly shortDate = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit', month: '2-digit', year: 'numeric'
  });
  showAdditionalMatches = false;
  selectedTop5Match: AdminTopMatch | null = null;
  updatingTop5MatchId: string | null = null;
  top5StatusError: string | null = null;
  removingTop5MatchId: string | null = null;
  private readonly topMatchesByMenteeId = new Map<string, AdminTopMatch[]>();
  private readonly topMatchDetailsById = new Map<string, Pick<Match, 'reasons' | 'matchedAreas'>>();
  private readonly loadingTop5MenteeIds = new Set<string>();
  private readonly top5LoadErrors = new Set<string>();
  private top5CacheVersion = 0;

  ngOnInit(): void {
    void this.refresh();
    const uid = this.authService.uid;
    if (uid && this.adminService.isLocalOperatorUI()) void this.adminService.canApproveInvitations(uid)
      .then(allowed => { this.canApprove = allowed && this.authService.uid === uid; })
      .catch(() => { this.canApprove = false; });
  }

  getMenteeName(mentee: AdminMentee): string {
    return this.adminService.getMenteeName(mentee);
  }

  formatSelectedAt(value: unknown): string {
    const date = this.getDate(value);

    if (!date) {
      return '—';
    }

    return this.shortDate.format(date) + ' ' + date.toLocaleTimeString('en-GB');
  }

  formatLastLogin(value: unknown): string {
    return value ? this.formatSelectedAt(value) : 'Never logged in';
  }

  getCohort(row: AdminMenteeRow): string | null {
    return normalizeAdminCohort(row.cohort);
  }

  onTabKeydown(event: KeyboardEvent): void {
    const tab = event.currentTarget as HTMLButtonElement;
    const next = getComputedStyle(tab).direction === 'rtl' ? -1 : 1;
    const current = this.views.findIndex(view => view.id === this.activeView);
    const last = this.views.length - 1;
    const indices: Record<string, number | undefined> = {
      ArrowLeft: (current - next + this.views.length) % this.views.length,
      ArrowRight: (current + next + this.views.length) % this.views.length,
      Home: 0,
      End: last
    };
    const index = Object.hasOwn(indices, event.key) ? indices[event.key] : undefined;

    if (index === undefined) return;
    event.preventDefault();
    this.activeView = this.views[index].id;
    tab.parentElement?.querySelector<HTMLButtonElement>(`#admin-tab-${this.activeView}`)?.focus();
  }

  get cohortStats() {
    const byCohort = new Map<string | null, {
      cohort: string | null; total: number; loggedIn: number; selected: number; assigned: number;
    }>();
    for (const row of this.dashboard?.rows ?? []) {
      const cohort = this.getCohort(row);
      const stats = byCohort.get(cohort) ?? { cohort, total: 0, loggedIn: 0, selected: 0, assigned: 0 };
      stats.total++;
      if (this.getDate(row.lastLoginAt) || this.getDate(row.firstLoginAt)) stats.loggedIn++;
      if (row.selectionStatus === 'selected') stats.selected++;
      if (row.assignedMentorKeys?.length) stats.assigned++;
      byCohort.set(cohort, stats);
    }
    return [...byCohort.values()].sort((left, right) =>
      left.cohort === null ? 1 : right.cohort === null ? -1 : left.cohort.localeCompare(right.cohort)
    );
  }

  formatDate(value: unknown): string {
    const date = this.getDate(value);
    return date ? this.shortDate.format(date) : '—';
  }

  get cohortMenteeRows(): AdminMenteeRow[] {
    const rows = this.dashboard?.rows ?? [];
    return this.cohortFilter === undefined
      ? rows
      : rows.filter(row => this.getCohort(row) === this.cohortFilter);
  }

  get menteeCounters() {
    const rows = this.cohortMenteeRows;
    const selected = rows.filter(row => row.selectionStatus === 'selected').length;
    return {
      all: rows.length,
      selected,
      waiting: rows.length - selected,
      neverLoggedIn: rows.filter(row => this.hasNeverLoggedIn(row)).length
    };
  }

  private hasNeverLoggedIn(row: AdminMenteeRow): boolean {
    return !this.getDate(row.lastLoginAt) && !this.getDate(row.firstLoginAt);
  }

  get filteredRows(): AdminMenteeRow[] {
    if (!this.dashboard) {
      return [];
    }

    const searchTerm = this.searchTerm.trim().toLocaleLowerCase();

    const rows = this.cohortMenteeRows.filter(row => {
      const matchesFilter = this.selectedFilter === 'all'
        || (this.selectedFilter === 'neverLoggedIn'
          ? this.hasNeverLoggedIn(row)
          : row.selectionStatus === this.selectedFilter);
      const searchableText = [
        this.getMenteeName(row),
        row.email,
        row.mentorName,
        row.mentorEmail,
        this.getCohort(row)
      ]
        .filter(Boolean)
        .join(' ')
        .toLocaleLowerCase();

      return matchesFilter && (!searchTerm || searchableText.includes(searchTerm));
    });

    return rows.sort((left, right) => this.compareMenteeRows(left, right));
  }

  setFilter(filter: MenteeFilter): void {
    this.selectedFilter = filter;
  }

  get cohortMentorRows(): AdminMentorRow[] {
    const mentors = this.dashboard?.mentorRows ?? [];
    const cohort = this.cohortFilter;
    if (cohort === undefined) return mentors;

    const linkedMentors = new Set<string>();
    for (const mentee of this.cohortMenteeRows) {
      mentee.assignedMentorKeys.forEach(key => linkedMentors.add(key));
      if (mentee.selectedMentorKey) linkedMentors.add(mentee.selectedMentorKey);
    }
    return mentors.filter(mentor =>
      (mentor.activeMatchCountsByCohort.get(cohort) ?? 0) > 0 || linkedMentors.has(mentor.id)
    );
  }

  get mentorCounters() {
    const rows = this.cohortMentorRows;
    const assigned = rows.filter(row => row.assignmentStatus === 'assigned').length;
    return { all: rows.length, assigned, available: rows.length - assigned };
  }

  get filteredMentorRows(): AdminMentorRow[] {
    if (!this.dashboard) {
      return [];
    }

    const searchTerm = this.mentorSearchTerm.trim().toLocaleLowerCase();

    return this.cohortMentorRows.filter(mentor => {
      const matchesFilter = this.mentorFilter === 'all'
        || mentor.assignmentStatus === this.mentorFilter;
      const searchableText = [
        mentor.mentorFullName,
        mentor.mentorEmail,
        mentor.assignedMenteeName,
        mentor.assignedMenteeEmail
      ]
        .filter(Boolean)
        .join(' ')
        .toLocaleLowerCase();

      return matchesFilter && (!searchTerm || searchableText.includes(searchTerm));
    });
  }

  setMentorFilter(filter: 'all' | 'available' | 'assigned'): void {
    this.mentorFilter = filter;
  }

  get cohortRelationships(): AdminRelationshipRow[] {
    const relationships: AdminRelationshipRow[] = [];
    const mentors = new Map(this.dashboard?.mentorRows.map(mentor => [mentor.id, mentor]));
    for (const mentee of this.cohortMenteeRows) {
      for (const key of mentee.assignedMentorKeys) {
        const mentor = mentors.get(key);
        if (mentor?.assignedMenteeUid !== mentee.id) continue;
        relationships.push({
          mentee: { ...mentee, mentorName: mentor.mentorFullName ?? null, mentorEmail: mentor.mentorEmail ?? null },
          mentorKey: key, accessState: mentor.accessState, invitationId: mentor.invitationId,
          invitationState: mentor.invitationState, invitedAt: mentor.invitedAt,
          firstInvitedAt: mentor.firstInvitedAt,
          invitationApprovedAt: mentor.invitationApprovedAt, invitationUpdatedAt: mentor.invitationUpdatedAt,
          status: getRelationshipStatus(mentor, mentor.connectedMenteeUid === mentee.id)
        });
      }
    }
    return relationships;
  }

  needsInvitationFollowUp(row: AdminRelationshipRow): boolean {
    const firstSent = this.getDate(row.firstInvitedAt) ?? this.getDate(row.invitedAt);
    return row.status !== 'connected' && !!firstSent && Date.now() - firstSent.getTime() >= 7 * 24 * 60 * 60 * 1000;
  }

  canQueueInvitation(row: AdminRelationshipRow): boolean {
    return this.canApprove && row.accessState === 'approved' && row.status !== 'connected' && !!row.mentee.mentorEmail && row.mentee.assignedMentorKeys.includes(row.mentorKey)
      && (row.status === 'selected' || (row.invitationState === 'sent' && !!row.invitationId));
  }

  assignmentAccessError = '';

  async changeAssignmentAccess(row: AdminRelationshipRow): Promise<void> {
    const uid = this.authService.uid;
    if (!uid || this.approving) return;
    const state = row.accessState === 'approved' ? 'revoked' : 'approved';
    this.assignmentAccessError = '';
    this.approving = true;
    try {
      await this.adminService.setAssignmentAccess(row.mentorKey, row.mentee.id, row.mentee.selectedAt, state, uid);
      const mentor = this.dashboard?.mentorRows.find(item => item.id === row.mentorKey);
      if (mentor) mentor.accessState = state;
    } catch (error) {
      this.assignmentAccessError = error instanceof Error ? error.message : 'Assignment access could not be changed.';
    } finally {
      this.approving = false;
    }
  }

  openInvitationConfirmation(row: AdminRelationshipRow): void {
    this.invitationError = '';
    this.invitationConfirmation = row;
  }

  async confirmInvitation(dialog: HTMLDialogElement): Promise<void> {
    const uid = this.authService.uid;
    const row = this.invitationConfirmation;
    if (!uid || !row || !this.canQueueInvitation(row) || this.approving || this.isLoading
        || this.updatingTop5MatchId || this.removingTop5MatchId) return;
    const mentor = this.dashboard?.mentorRows.find(item => item.id === row.mentorKey);
    if (!mentor || mentor.connectedMenteeUid === row.mentee.id) return;
    this.approving = true;
    this.invitationError = '';
    this.invitationNotice = '';
    try {
      const resendOf = row.invitationState === 'sent' ? row.invitationId : undefined;
      const id = await this.adminService.queueInvitation(uid, row.mentee, mentor, resendOf);
      mentor.invitationId = id;
      mentor.invitationState = 'approved';
      this.invitationNotice = (resendOf ? 'Resend queued' : 'Invitation queued') + ' for local delivery. Invitation ID: ' + id;
      dialog.close();
    } catch {
      this.invitationError = 'Could not queue the invitation. Check operator permission, the mentee name and assignment, and refresh before retrying.';
    } finally {
      this.approving = false;
    }
  }

  get relationshipCounters(): Record<'all' | RelationshipStatus, number> {
    const counts = { all: 0, selected: 0, pendingInvitation: 0, invited: 0, connected: 0 };
    for (const { status } of this.cohortRelationships) {
      counts.all++;
      counts[status]++;
    }
    return counts;
  }

  get filteredRelationships(): AdminRelationshipRow[] {
    const search = this.relationshipSearchTerm.trim().toLocaleLowerCase();
    return this.cohortRelationships
      .filter(({ mentee, status }) =>
        (this.relationshipFilter === 'all' || this.relationshipFilter === status)
        && (!search || [this.getMenteeName(mentee), mentee.email, mentee.mentorName, mentee.mentorEmail]
          .some(value => value?.toLocaleLowerCase().includes(search)))
      )
      .sort((left, right) =>
        this.getTimestampMillis(right.mentee.selectedAt) - this.getTimestampMillis(left.mentee.selectedAt)
      );
  }

  toggleMenteeSort(sortKey: MenteeSortKey): void {
    if (this.menteeSortKey === sortKey) {
      this.menteeSortDirection = this.menteeSortDirection === 'asc' ? 'desc' : 'asc';
      return;
    }

    this.menteeSortKey = sortKey;
    this.menteeSortDirection = 'asc';
  }

  menteeSort(key: MenteeSortKey): 'ascending' | 'descending' | null {
    return this.menteeSortKey === key
      ? this.menteeSortDirection === 'asc' ? 'ascending' : 'descending'
      : null;
  }

  sortIndicator(key: MenteeSortKey): string {
    const sort = this.menteeSort(key);
    return sort === 'ascending' ? '↑' : sort === 'descending' ? '↓' : '↕';
  }

  async copyMentorEmail(email: string | null): Promise<void> {
    if (!email || !navigator.clipboard) {
      return;
    }

    await navigator.clipboard.writeText(email);
    this.copiedMentorEmail = email;
    setTimeout(() => {
      if (this.copiedMentorEmail === email) {
        this.copiedMentorEmail = null;
      }
    }, 1600);
  }

  async exportWorkbook(): Promise<void> {
    if (!this.dashboard) {
      return;
    }

    this.isExporting = true;

    try {
      const XLSX = await import('xlsx');
      const workbook = XLSX.utils.book_new();
      const menteesSheet = XLSX.utils.aoa_to_sheet([
        ['Mentee', 'Mentee email', 'Status', 'Selected mentor', 'Mentor email', 'Selected rank', 'Selected at', 'Last login',
          this.languageService.t('adminCohort'), this.languageService.t('adminAccountCreated'),
          this.languageService.t('adminFirstLogin'), this.languageService.t('adminFirstSelection')],
        ...this.filteredRows.map(row => [
          this.getMenteeName(row),
          row.email,
          row.selectionStatus,
          row.mentorName ?? '',
          row.mentorEmail ?? '',
          row.selectionStatus === 'selected' ? row.selectedMentorRank ?? '' : '',
          this.getDate(row.selectedAt) ?? '',
          this.getDate(row.lastLoginAt) ?? 'Never logged in',
          this.getCohort(row) ?? '',
          this.getDate(row.createdAt) ?? '',
          this.getDate(row.firstLoginAt) ?? '',
          this.getDate(row.firstSelectionAt) ?? ''
        ])
      ]);
      const mentorsSheet = XLSX.utils.aoa_to_sheet([
        ['Mentor', 'Email', 'Status', 'Assigned mentee', 'Assigned mentee email', 'Assigned at'],
        ...this.filteredMentorRows.map(mentor => [
          mentor.mentorFullName ?? '',
          mentor.mentorEmail ?? '',
          mentor.assignmentStatus,
          mentor.assignedMenteeName ?? '',
          mentor.assignedMenteeEmail ?? '',
          this.getDate(mentor.assignedAt) ?? ''
        ])
      ]);
      const recentSelectionsSheet = XLSX.utils.aoa_to_sheet([
        ['Mentee', 'Mentee email', 'Mentor', 'Mentor email', 'Selected rank', 'Selected at'],
        ...this.dashboard.recentSelections.map(selection => [
          this.getMenteeName(selection),
          selection.email,
          selection.mentorName ?? '',
          selection.mentorEmail ?? '',
          selection.selectedMentorRank ?? '',
          this.getDate(selection.selectedAt) ?? ''
        ])
      ]);

      this.configureExportSheet(menteesSheet, [22, 28, 12, 24, 28, 15, 22, 22, 18, 20, 26, 26]);
      this.configureExportSheet(mentorsSheet, [28, 28, 12, 24, 28, 22]);
      this.configureExportSheet(recentSelectionsSheet, [22, 28, 24, 28, 15, 22]);
      XLSX.utils.book_append_sheet(workbook, menteesSheet, 'Mentees');
      XLSX.utils.book_append_sheet(workbook, mentorsSheet, 'Mentors');
      XLSX.utils.book_append_sheet(workbook, recentSelectionsSheet, 'Recent Selections');
      XLSX.writeFile(workbook, 'mentor-match-admin.xlsx', { compression: true });
    } finally {
      this.isExporting = false;
    }
  }

  async refresh(): Promise<void> {
    this.isLoading = true;
    this.loadFailed = false;
    this.clearTop5Cache();
    this.expandedTop5MenteeId = null;

    try {
      this.dashboard = await this.adminService.getDashboard();
      this.lastUpdated = new Date();
    } catch {
      this.loadFailed = true;
    } finally {
      this.isLoading = false;
    }
  }

  formatLastUpdated(): string {
    return this.lastUpdated ? this.formatDate(this.lastUpdated) : 'Not loaded yet';
  }

  getTopMatchStatus(match: AdminTopMatch): 'available' | 'notInterested' | 'selected' | 'unavailable' {
    if (match.isUnavailable) {
      return 'unavailable';
    }

    if (match.decision === 'passed') {
      return 'notInterested';
    }

    return match.decision === 'selected' ? 'selected' : 'available';
  }

  getTopMatchStatusLabel(match: AdminTopMatch): string {
    switch (this.getTopMatchStatus(match)) {
      case 'notInterested':
        return 'Not interested';
      case 'selected':
        return 'Selected';
      case 'unavailable':
        return 'Unavailable';
      default:
        return 'Available';
    }
  }

  isTopMatchStatusUpdating(match: AdminTopMatch): boolean {
    return this.updatingTop5MatchId === match.id;
  }

  async updateTopMatchStatus(menteeUid: string, match: AdminTopMatch, event: Event): Promise<void> {
    if (this.updatingTop5MatchId || this.removingTop5MatchId) {
      return;
    }

    const select = event.target as HTMLSelectElement;
    const nextStatus = select.value as 'available' | 'notInterested' | 'selected';
    const currentStatus = this.getTopMatchStatus(match);

    if (nextStatus === currentStatus) {
      return;
    }

    if (currentStatus === 'selected' && nextStatus !== 'available') {
      select.value = currentStatus;
      return;
    }

    if (
      currentStatus === 'selected'
      && !window.confirm('Change this selected mentor back to Available? This will remove the mentor assignment.')
    ) {
      select.value = currentStatus;
      return;
    }

    this.updatingTop5MatchId = match.id;
    this.top5StatusError = null;

    try {
      if (currentStatus === 'selected') {
        await this.adminService.clearTopMatchSelection(menteeUid, match);
      } else {
        await this.adminService.updateTopMatchStatus(menteeUid, match, nextStatus);
      }

      match.decision = nextStatus === 'available'
        ? 'pending'
        : nextStatus === 'notInterested'
          ? 'passed'
          : 'selected';
      match.isSelected = match.decision === 'selected';
      this.updateCachedAssignmentAvailability(menteeUid, match.mentorKey, match.id, match.isSelected);
    } catch (error) {
      this.top5StatusError = error instanceof Error
        ? error.message
        : 'Unable to update this match status. Please try again.';
      select.value = currentStatus;
    } finally {
      this.updatingTop5MatchId = null;
    }
  }

  async removeMatch(menteeUid: string, match: AdminTopMatch): Promise<void> {
    if (this.updatingTop5MatchId || this.removingTop5MatchId) {
      return;
    }

    this.top5StatusError = null;
    // Dashboard data can be stale. The service checks current match, profile,
    // and assignment documents together before deleting anything.
    if (!window.confirm(`Remove the match with ${match.mentorFullName ?? 'this mentor'} for this mentee? This cannot be undone.`)) {
      return;
    }

    this.removingTop5MatchId = match.id;
    try {
      await this.adminService.removeMatch(menteeUid, match);
      const matches = this.topMatchesByMenteeId.get(menteeUid);
      if (matches) {
        this.topMatchesByMenteeId.set(menteeUid, matches.filter(item => item.id !== match.id));
      }
      const mentor = this.dashboard?.mentorRows.find(row => row.id === match.mentorKey);
      if (mentor) {
        mentor.activeMatchCount = Math.max(0, mentor.activeMatchCount - 1);
        const mentee = this.dashboard?.rows.find(row => row.id === menteeUid);
        if (mentee) {
          const cohort = this.getCohort(mentee);
          const count = mentor.activeMatchCountsByCohort.get(cohort) ?? 0;
          if (count > 1) mentor.activeMatchCountsByCohort.set(cohort, count - 1);
          else mentor.activeMatchCountsByCohort.delete(cohort);
        }
        if (
          mentor.activeMatchCount === 0
          && mentor.assignmentStatus !== 'assigned'
          && !this.dashboard?.rows.some(row => row.selectedMentorKey === mentor.id)
        ) {
          this.dashboard!.mentorRows = this.dashboard!.mentorRows.filter(row => row.id !== mentor.id);
        }
      }
      this.topMatchDetailsById.delete(match.id);
      if (this.selectedTop5Match?.id === match.id) {
        this.closeMatchReason();
      }
    } catch (error) {
      this.top5StatusError = (error as { code?: string })?.code === 'permission-denied'
        ? 'Firestore denied match removal. Confirm your admin role and that the updated Firestore rules are deployed. No records were deleted.'
        : error instanceof Error
          ? error.message
          : 'Unable to remove this match. Please try again.';
    } finally {
      this.removingTop5MatchId = null;
    }
  }

  get top5MenteeName(): string {
    const mentee = this.dashboard?.rows.find(row => row.id === this.expandedTop5MenteeId);
    return mentee ? this.getMenteeName(mentee) : '';
  }

  async openTop5(menteeUid: string): Promise<void> {
    this.expandedTop5MenteeId = menteeUid;
    this.showAdditionalMatches = false;
    this.top5StatusError = null;
    await this.loadTop5(menteeUid);
  }

  closeTop5(): void {
    this.expandedTop5MenteeId = null;
    this.closeMatchReason();
  }

  getTop5Matches(menteeUid: string): AdminTopMatch[] | undefined {
    return this.topMatchesByMenteeId.get(menteeUid);
  }

  isTop5Loading(menteeUid: string): boolean {
    return this.loadingTop5MenteeIds.has(menteeUid);
  }

  hasTop5LoadError(menteeUid: string): boolean {
    return this.top5LoadErrors.has(menteeUid);
  }

  openMatchReason(match: AdminTopMatch): void {
    this.selectedTop5Match = match;
  }

  closeMatchReason(): void {
    this.selectedTop5Match = null;
  }

  getLocalizedArray(value: LegacyLocalizedField<string[]>): string[] {
    return Array.isArray(value)
      ? value
      : value[this.languageService.language()] ?? value.en ?? value.he ?? [];
  }

  getTopMatchDetails(matchId: string): Pick<Match, 'reasons' | 'matchedAreas'> | undefined {
    return this.topMatchDetailsById.get(matchId);
  }

  private async loadTop5(menteeUid: string): Promise<void> {
    if (this.topMatchesByMenteeId.has(menteeUid) || this.loadingTop5MenteeIds.has(menteeUid)) {
      return;
    }

    const cacheVersion = this.top5CacheVersion;
    this.loadingTop5MenteeIds.add(menteeUid);
    this.top5LoadErrors.delete(menteeUid);

    try {
      const { topMatches, matchDetailsById } = await this.adminService.getTopMatches(
        menteeUid,
        this.dashboard?.mentorRows ?? []
      );

      if (cacheVersion === this.top5CacheVersion) {
        this.topMatchesByMenteeId.set(menteeUid, topMatches);
        matchDetailsById.forEach((details, matchId) => this.topMatchDetailsById.set(matchId, details));
      }
    } catch {
      if (cacheVersion === this.top5CacheVersion) {
        this.top5LoadErrors.add(menteeUid);
      }
    } finally {
      if (cacheVersion === this.top5CacheVersion) {
        this.loadingTop5MenteeIds.delete(menteeUid);
      }
    }
  }

  private clearTop5Cache(): void {
    this.top5CacheVersion += 1;
    this.topMatchesByMenteeId.clear();
    this.topMatchDetailsById.clear();
    this.loadingTop5MenteeIds.clear();
    this.top5LoadErrors.clear();
  }

  private updateCachedAssignmentAvailability(
    menteeUid: string,
    mentorKey: string,
    matchId: string,
    isAssigned: boolean
  ): void {
    const dashboard = this.dashboard;

    if (dashboard) {
      const mentee = dashboard.rows.find(row => row.id === menteeUid);
      const mentor = dashboard.mentorRows.find(row => row.id === mentorKey);

      if (mentee) {
        const assignedKeys = new Set(mentee.assignedMentorKeys);
        if (isAssigned) assignedKeys.add(mentorKey);
        else assignedKeys.delete(mentorKey);
        mentee.assignedMentorKeys = [...assignedKeys];

        const wasSelected = mentee.selectionStatus === 'selected';
        mentee.selectionStatus = isAssigned ? 'selected' : 'waiting';
        mentee.selectedMatchId = isAssigned ? matchId : undefined;
        mentee.selectedMentorKey = isAssigned ? mentorKey : undefined;
        mentee.selectedMentorRank = isAssigned
          ? this.topMatchesByMenteeId.get(menteeUid)?.find(match => match.mentorKey === mentorKey)?.rank
          : undefined;
        mentee.selectedAt = isAssigned ? new Date() : undefined;
        mentee.mentorName = isAssigned ? mentor?.mentorFullName ?? null : null;
        mentee.mentorEmail = isAssigned ? mentor?.mentorEmail ?? null : null;

        if (wasSelected !== isAssigned) {
          dashboard.selectedCount += isAssigned ? 1 : -1;
          dashboard.waitingCount += isAssigned ? -1 : 1;
          dashboard.assignedMentorsCount += isAssigned ? 1 : -1;
          dashboard.selectionPercentage = dashboard.totalMentees
            ? Math.round((dashboard.selectedCount / dashboard.totalMentees) * 100)
            : 0;
          dashboard.recentSelections = dashboard.rows
            .filter(row => row.selectionStatus === 'selected')
            .sort((left, right) => this.getTimestampMillis(right.selectedAt) - this.getTimestampMillis(left.selectedAt))
            .slice(0, 5);
        }
      }

      if (mentor) {
        mentor.invitationId = undefined;
        mentor.invitationState = undefined;
        mentor.invitationApprovedAt = undefined;
        mentor.invitationUpdatedAt = undefined;
        mentor.firstInvitedAt = undefined;
        mentor.invitedAt = undefined;
        mentor.connectedMenteeUid = undefined;
        const remainingLocks = (mentor.selectionMenteeUids ?? []).filter(uid => uid !== menteeUid);
        mentor.selectionMenteeUids = isAssigned ? [...remainingLocks, menteeUid] : remainingLocks;
        mentor.assignmentStatus = isAssigned || remainingLocks.length ? 'assigned' : 'available';
        mentor.assignedMenteeUid = isAssigned ? menteeUid : remainingLocks.length === 1 ? remainingLocks[0] : null;
        mentor.assignedMatchId = isAssigned ? matchId : undefined;
        const owner = dashboard.rows.find(row => row.id === mentor.assignedMenteeUid);
        mentor.assignedMenteeName = owner ? this.getMenteeName(owner) : null;
        mentor.assignedMenteeEmail = owner?.email ?? null;
        mentor.assignedAt = isAssigned ? new Date() : undefined;
      }
    }

    const currentMentor = dashboard?.mentorRows.find(row => row.id === mentorKey);
    this.topMatchesByMenteeId.forEach((matches, cachedMenteeUid) => {
      matches
        .filter(match => match.mentorKey === mentorKey)
        .forEach(match => {
          match.isUnavailable = currentMentor?.assignmentStatus === 'assigned' && currentMentor.assignedMenteeUid !== cachedMenteeUid;
        });
    });
  }

  private compareMenteeRows(left: AdminMenteeRow, right: AdminMenteeRow): number {
    let comparison: number;

    switch (this.menteeSortKey) {
      case 'status':
        comparison = left.selectionStatus.localeCompare(right.selectionStatus);
        break;
      case 'createdAt': {
        const leftDate = this.getDate(left.createdAt);
        const rightDate = this.getDate(right.createdAt);
        if (!leftDate || !rightDate) {
          return Number(!leftDate) - Number(!rightDate) || this.getMenteeName(left).localeCompare(this.getMenteeName(right));
        }
        comparison = leftDate.getTime() - rightDate.getTime();
        break;
      }
      case 'lastLoginAt':
        comparison = this.getTimestampMillis(left.lastLoginAt) - this.getTimestampMillis(right.lastLoginAt);
        break;
      case 'selectedAt':
        comparison = this.getTimestampMillis(left.selectedAt) - this.getTimestampMillis(right.selectedAt);
        break;
      case 'selectedRank':
        comparison = (left.selectedMentorRank ?? -1) - (right.selectedMentorRank ?? -1);
        break;
      default:
        comparison = this.getMenteeName(left).localeCompare(this.getMenteeName(right));
    }

    return this.menteeSortDirection === 'asc' ? comparison : -comparison;
  }

  private getTimestampMillis(value: unknown): number {
    return this.getDate(value)?.getTime() ?? 0;
  }

  private getDate(value: unknown): Date | null {
    const date = value instanceof Date ? value :
      value && typeof value === 'object' && 'toDate' in value && typeof value.toDate === 'function'
        ? value.toDate()
        : null;
    return date instanceof Date && Number.isFinite(date.getTime()) ? date : null;
  }

  private configureExportSheet(sheet: import('xlsx').WorkSheet, widths: number[]): void {
    sheet['!cols'] = widths.map(width => ({ wch: width }));
    sheet['!autofilter'] = { ref: sheet['!ref'] ?? 'A1' };
  }

  async logout(): Promise<void> {
    await this.authService.logout();
    await this.router.navigateByUrl('/login', { replaceUrl: true });
  }
}
