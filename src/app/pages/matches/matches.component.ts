import { AfterViewInit, Component, DestroyRef, Directive, ElementRef, inject, signal, viewChild, ChangeDetectionStrategy } from '@angular/core';
import { AsyncPipe, NgTemplateOutlet } from '@angular/common';
import { Router } from '@angular/router';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  BehaviorSubject,
  catchError,
  combineLatest,
  map,
  of,
  shareReplay,
  switchMap,
  tap
} from 'rxjs';

import { Match } from '../../models/match.model';
import type { RelationshipStatus } from '../../models/relationship-status.model';
import type { LegacyLocalizedField } from '../../models/match.model';
import { Mentee } from '../../models/mentee.model';
import {
  MatchesService,
  FeedbackActionLimitError,
  MenteeAlreadySelectedError,
  MentorUnavailableError
} from '../../services/matches.service';
import { MenteeService } from '../../services/mentee.service';
import { AuthService } from '../../services/auth.service';
import { LanguageService } from '../../services/language.service';
import { SHARED_EXTRA_SECTIONS, connectionTags, sharedSection, type SharedProfileFields } from '../../models/shared-mentee-profile.model';
import { PortalContactComponent } from '../../components/mentor-portal/portal-contact';
import { PortalLoadingOverlayComponent } from '../../components/mentor-portal/portal-loading-overlay';
import { PortalHeaderComponent } from '../../components/mentor-portal/portal-header';
import { PortalProfileComponent } from '../../components/mentor-portal/portal-profile';
import { SelectedProfileLayoutComponent } from '../../components/mentor-portal/selected-profile-layout';

const beginningNextSteps = { heading: 'mentorJourneyHeading', message: 'mentorJourneyMessage' } as const;

@Directive({ selector: 'dialog[appMentorModal]' })
class MentorModalDirective implements AfterViewInit {
  private readonly dialog = inject<ElementRef<HTMLDialogElement>>(ElementRef);

  ngAfterViewInit(): void {
    this.dialog.nativeElement.showModal();
  }
}

@Component({
  selector: 'app-matches',
  standalone: true,
  imports: [AsyncPipe, NgTemplateOutlet, PortalContactComponent, PortalLoadingOverlayComponent, PortalHeaderComponent, PortalProfileComponent, SelectedProfileLayoutComponent, MentorModalDirective],
  templateUrl: './matches.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: [
    '../../components/mentor-portal/portal-page.scss',
    '../../components/mentor-portal/portal-tags.scss',
    './matches.component.scss',
    './match-details.scss',
    './match-actions.scss',
    './match-mobile.scss',
    './my-mentor.scss'
  ]
})
export class MatchesComponent {
  private readonly matchesService = inject(MatchesService);
  private readonly menteeService = inject(MenteeService);
  private readonly authService = inject(AuthService);
  readonly languageService = inject(LanguageService);
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly refreshMatches$ = new BehaviorSubject<void>(undefined);
  private readonly myMentorLayout = viewChild<SelectedProfileLayoutComponent>('myMentorLayout');

  readonly matchesState$ = this.refreshMatches$.pipe(
    switchMap(() => this.matchesService.getMyMatches().pipe(
      map(matches => ({ matches, hasError: false })),
      catchError(() => of({ matches: [] as Match[], hasError: true }))
    )),
    shareReplay({ bufferSize: 1, refCount: true })
  );
  private readonly assignmentState = signal<'unknown' | 'unselected' | 'assigned'>('unknown');
  private readonly menteeSession$ = this.menteeService.getMenteeSession().pipe(
    tap(({ signedIn, mentee, assignment, assignmentState }) => {
      this.assignmentState.set(assignmentState);
      if (!signedIn) {
        this.pendingMentorSelection = null;
        this.showSelectionSuccess = false;
        this.selectionMessage = null;
        if (!this.isLoggingOut) {
          void this.router.navigateByUrl('/login', { replaceUrl: true });
        }
      }

      const mentorKey = assignment?.id ?? mentee?.selectedMentorKey;
      if (this.savedMentorKey && this.savedMentorKey !== mentorKey) {
        this.showSelectionSuccess = false;
      }
      this.savedMentorKey = mentorKey;
      if (mentorKey) {
        this.awaitingSavedSelection = false;
        this.cancelMentorSelection();
      }
    })
  );
  readonly nextSteps = {
    selected: beginningNextSteps,
    pendingInvitation: beginningNextSteps,
    invited: { heading: 'mentorInvitationHeading', message: 'mentorInvitationMessage' },
    connected: { heading: 'mentorConnectionHeading', message: 'mentorConnectionMessage' }
  } as const satisfies Record<RelationshipStatus, { heading: string; message: string }>;
  readonly viewState$ = combineLatest([this.matchesState$, this.menteeSession$]).pipe(
    map(([{ matches, hasError }, { signedIn, mentee, assignment, sharedMentor, relationshipStatus }]) => {
      if (!signedIn) return null;
      const mentorKey = assignment?.id;
      const matchId = assignment?.matchId ?? (mentorKey === mentee?.selectedMentorKey ? mentee?.selectedMatchId : undefined);
      const eligible = matches.filter(match => match.mentorKey === mentorKey
        && (!assignment?.mentorUid || !match.mentorUid || assignment.mentorUid === match.mentorUid));
      const selectedMatch = matchId ? eligible.find(match => match.id === matchId)
        : eligible.find(match => match.decision === 'selected') ?? eligible[0];
      const assignedMatch = assignment?.matchId && assignment.mentorUid
        ? eligible.find(match => match.id === assignment.matchId && match.decision === 'selected'
          && match.menteeUid === assignment.menteeUid && match.mentorUid === assignment.mentorUid)
        : undefined;
      return {
        matches: mentorKey ? [] : matches.slice(0, 3), hasError, mentee, mentorKey, selectedMatch,
        sharedMentor: assignment?.accessState === 'approved' ? sharedMentor : null, assignedMatch, legacyMatch: !assignment?.mentorUid || !assignment.matchId ? selectedMatch : undefined,
        relationshipStatus
      };
    }),
    shareReplay({ bufferSize: 1, refCount: true })
  );
  currentMatchIndex = 0;
  expandedMatchId: string | null = null;
  isMatchesLoading = true;
  isLoggingOut = false;
  isFinalSelectionInProgress = false;
  pendingMentorSelection: Match | null = null;
  showSelectionSuccess = false;
  feedbackMatchId: string | null = null;
  private awaitingSavedSelection = false;
  private savedMentorKey: string | undefined;
  selectionMessage: 'unavailable' | 'alreadySelected' | 'feedbackActionLimit' | 'error' | null = null;
  private touchStart: { x: number; y: number } | null = null;
  private suppressDecisionClick = false;
  private swipeFeedbackTimeout: ReturnType<typeof setTimeout> | null = null;
  private visibleMatchIds: string[] = [];
  swipeTransition: 'outgoing-left' | 'outgoing-right' | 'incoming-left' | 'incoming-right' | null = null;

  constructor() {
    this.resetMobileScrollPosition();

    this.viewState$
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(viewState => {
        this.reconcileVisibleMatchIndex(viewState?.matches ?? []);
        this.finishLoading();
      });

    this.destroyRef.onDestroy(() => {
      if (this.swipeFeedbackTimeout) {
        clearTimeout(this.swipeFeedbackTimeout);
      }
    });
  }

  get loadingMessage(): string {
    if (this.isLoggingOut) return this.languageService.t('signingYouOut');
    if (this.authService.currentRole === 'mentee') {
      const assignmentState = this.assignmentState();
      if (assignmentState === 'assigned') return this.languageService.t('loadingMentorProfile');
      if (assignmentState === 'unselected') return this.languageService.t('preparingMatches');
    }
    return this.languageService.t('loadingProfile');
  }

  getActiveMatch(matches: Match[]): Match | null {
    return matches[this.getActiveMatchIndex(matches)] ?? null;
  }

  private reconcileVisibleMatchIndex(matches: Match[]): void {
    const currentMatchId = this.visibleMatchIds[this.getActiveMatchIndexFromLength(this.visibleMatchIds.length)];

    if (currentMatchId) {
      const currentMatchIndex = matches.findIndex(match => this.getMatchKey(match) === currentMatchId);

      if (currentMatchIndex >= 0) {
        this.currentMatchIndex = currentMatchIndex;
      } else {
        this.currentMatchIndex = this.getActiveMatchIndex(matches);
      }
    } else {
      this.currentMatchIndex = this.getActiveMatchIndex(matches);
    }

    this.visibleMatchIds = matches.map(match => this.getMatchKey(match));
  }

  private getActiveMatchIndexFromLength(length: number): number {
    return length ? Math.min(this.currentMatchIndex, length - 1) : 0;
  }

  private getMatchKey(match: Match): string {
    return match.id ?? match.mentorKey;
  }

  private finishLoading(): void {
    if (!this.isMatchesLoading) {
      return;
    }

    this.isMatchesLoading = false;
    this.resetMobileScrollPosition();
  }

  retryMatches(): void {
    this.isMatchesLoading = true;
    this.resetMobileScrollPosition();
    this.refreshMatches$.next();
  }

  getActiveMatchIndex(matches: Match[]): number {
    if (!matches.length) {
      return 0;
    }

    return Math.min(this.currentMatchIndex, matches.length - 1);
  }

  showPreviousMatch(matches: Match[]): void {
    const activeIndex = this.getActiveMatchIndex(matches);
    this.expandedMatchId = null;
    this.currentMatchIndex = activeIndex === 0 ? matches.length - 1 : activeIndex - 1;
  }

  showNextMatch(matches: Match[]): void {
    const activeIndex = this.getActiveMatchIndex(matches);
    this.expandedMatchId = null;
    this.currentMatchIndex = activeIndex === matches.length - 1 ? 0 : activeIndex + 1;
  }

  showMatch(index: number): void {
    this.expandedMatchId = null;
    this.currentMatchIndex = index;
  }

  getMentorFirstName(mentorDisplayName: string): string {
    return mentorDisplayName.trim().split(/\s+/)[0] ?? '';
  }

  getPickLabel(rank: number): string {
    return rank === 1
      ? this.languageService.t('topPick')
      : this.languageService.t('pick', { rank });
  }

  getConnectionAreas(match: Match): string[] {
    return [
      ...this.getLocalizedArray(match.matchedAreas),
      ...this.getLocalizedArray(match.mentorInterests)
    ];
  }

  readonly sharedSection = sharedSection;
  readonly connectionTags = connectionTags;

  approvedDetails(profile: SharedProfileFields | null | undefined) {
    if (!profile) return [];
    const language = this.languageService.language();
    return SHARED_EXTRA_SECTIONS.flatMap(section => {
      const content = sharedSection(profile, section.key, language);
      return content ? [{ key: section.key, label: section[language], content }] : [];
    });
  }

  getLocalizedText(value?: LegacyLocalizedField<string>): string {
    return typeof value === 'string'
      ? value
      : value?.[this.languageService.language()] || value?.en || value?.he || '';
  }

  getLocalizedArray(value?: LegacyLocalizedField<string[]>): string[] {
    return Array.isArray(value)
      ? value
      : [value?.[this.languageService.language()], value?.en, value?.he].find(items => items?.length) ?? [];
  }

  isFinalSelectionLocked(mentee: Mentee | null): boolean {
    return Boolean(this.savedMentorKey || mentee?.selectedMentorKey || mentee?.selectedMatchId) || (this.awaitingSavedSelection && !this.isFinalSelectionInProgress);
  }

  dismissSelectionMessage(): void {
    this.selectionMessage = null;
  }

  isProfileExpanded(match: Match): boolean {
    return this.expandedMatchId === this.getProfileKey(match);
  }

  toggleProfile(match: Match): void {
    const profileKey = this.getProfileKey(match);
    this.expandedMatchId = this.expandedMatchId === profileKey ? null : profileKey;
  }

  private getProfileKey(match: Match): string {
    return this.getMatchKey(match);
  }

  isNotInterested(match: Match): boolean {
    return match.decision === 'passed';
  }

  isFeedbackActionInProgress(match: Match): boolean {
    return this.feedbackMatchId === match.id;
  }

  async toggleNotInterested(event: MouseEvent, match: Match, mentee: Mentee | null): Promise<void> {
    event.preventDefault();
    event.stopPropagation();

    if (
      this.suppressDecisionClick
      || !match.id
      || this.isFeedbackActionInProgress(match)
      || this.isFinalSelectionInProgress
      || this.pendingMentorSelection
      || this.isFinalSelectionLocked(mentee)
    ) {
      return;
    }

    this.feedbackMatchId = match.id;
    this.selectionMessage = null;

    try {
      await this.matchesService.toggleNotInterested(match);
    } catch (error) {
      this.selectionMessage = error instanceof FeedbackActionLimitError
        ? 'feedbackActionLimit'
        : error instanceof MenteeAlreadySelectedError
          ? 'alreadySelected'
          : 'error';
    } finally {
      this.feedbackMatchId = null;
    }
  }

  onMatchTouchStart(event: TouchEvent): void {
    const touch = event.touches.item(0);

    if (!touch) {
      return;
    }

    this.touchStart = { x: touch.clientX, y: touch.clientY };
  }

  onMatchTouchEnd(event: TouchEvent, matches: Match[]): void {
    const touch = event.changedTouches.item(0);
    const touchStart = this.touchStart;
    this.touchStart = null;

    if (!touch || !touchStart) {
      return;
    }

    const horizontalDistance = touch.clientX - touchStart.x;
    const verticalDistance = touch.clientY - touchStart.y;

    if (
      this.swipeTransition ||
      Math.abs(horizontalDistance) < 56 ||
      Math.abs(horizontalDistance) <= Math.abs(verticalDistance)
    ) {
      return;
    }

    event.preventDefault();
    this.suppressDecisionClick = true;
    setTimeout(() => (this.suppressDecisionClick = false), 350);

    if (horizontalDistance < 0) {
      this.playSwipeTransition(matches, 'left');
    } else {
      this.playSwipeTransition(matches, 'right');
    }
  }

  private playSwipeTransition(matches: Match[], direction: 'left' | 'right'): void {
    if (this.prefersReducedMotion()) {
      direction === 'left' ? this.showNextMatch(matches) : this.showPreviousMatch(matches);
      return;
    }

    if (this.swipeFeedbackTimeout) {
      clearTimeout(this.swipeFeedbackTimeout);
    }

    const activeIndex = this.getActiveMatchIndex(matches);
    const incomingIndex = direction === 'left'
      ? (activeIndex === matches.length - 1 ? 0 : activeIndex + 1)
      : (activeIndex === 0 ? matches.length - 1 : activeIndex - 1);

    this.expandedMatchId = null;
    this.swipeTransition = `outgoing-${direction}`;
    this.swipeFeedbackTimeout = setTimeout(() => {
      this.currentMatchIndex = incomingIndex;
      this.swipeTransition = `incoming-${direction}`;
      this.swipeFeedbackTimeout = setTimeout(() => {
        this.swipeTransition = null;
        this.swipeFeedbackTimeout = null;
      }, 110);
    }, 110);
  }

  private prefersReducedMotion(): boolean {
    return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  private resetMobileScrollPosition(): void {
    if (typeof window === 'undefined' || !window.matchMedia('(max-width: 720px)').matches) {
      return;
    }

    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }

  chooseMentor(event: MouseEvent, match: Match, mentee: Mentee | null): void {
    if (
      this.suppressDecisionClick ||
      !match.id ||
      this.isFinalSelectionInProgress ||
      this.pendingMentorSelection ||
      this.isFinalSelectionLocked(mentee)
    ) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    this.pendingMentorSelection = match;
  }

  cancelMentorSelection(): void {
    if (!this.isFinalSelectionInProgress) {
      this.pendingMentorSelection = null;
    }
  }

  closeSelectionSuccess(dialog: HTMLDialogElement): void {
    dialog.close();
    this.showSelectionSuccess = false;
    this.myMentorLayout()?.focusTitle();
  }

  confirmMentorSelection(): void {
    const match = this.pendingMentorSelection;

    if (!match || this.isFinalSelectionInProgress) {
      return;
    }

    this.isFinalSelectionInProgress = true;
    this.awaitingSavedSelection = true;
    void this.saveFinalSelection(match);
  }

  private async saveFinalSelection(match: Match): Promise<void> {
    this.selectionMessage = null;
    try {
      await this.matchesService.selectMentor(match);
      if (!this.destroyRef.destroyed) {
        this.showSelectionSuccess = this.awaitingSavedSelection || this.savedMentorKey === match.mentorKey;
      }
    } catch (error) {
      if (error instanceof MentorUnavailableError) {
        this.selectionMessage = 'unavailable';
        this.awaitingSavedSelection = false;
        this.refreshMatches$.next();
      } else if (error instanceof MenteeAlreadySelectedError) {
        this.selectionMessage = 'alreadySelected';
      } else {
        this.selectionMessage = 'error';
        this.awaitingSavedSelection = false;
        console.error('Failed to save final mentor selection:', error);
      }
    } finally {
      this.isFinalSelectionInProgress = false;
      this.pendingMentorSelection = null;
    }
  }

  async logout(): Promise<void> {
    if (this.isLoggingOut) {
      return;
    }

    this.isLoggingOut = true;

    try {
      await new Promise<void>(resolve => setTimeout(resolve, 2000));
      await this.authService.logout();
      await this.router.navigateByUrl('/login', { replaceUrl: true });
    } finally {
      this.isLoggingOut = false;
    }
  }
}
