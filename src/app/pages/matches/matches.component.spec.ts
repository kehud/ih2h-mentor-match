import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { BehaviorSubject, combineLatest, map } from 'rxjs';

import { Match } from '../../models/match.model';
import { Mentee } from '../../models/mentee.model';
import type { RelationshipStatus } from '../../models/relationship-status.model';
import { AuthService } from '../../services/auth.service';
import { LanguageService } from '../../services/language.service';
import { MatchesService, MenteeAlreadySelectedError, MentorUnavailableError } from '../../services/matches.service';
import type { MentorAssignment } from '../../models/admin.model';
import type { SharedProfileFields } from '../../models/shared-mentee-profile.model';
import { MenteeService } from '../../services/mentee.service';
import { MatchesComponent } from './matches.component';

describe('MatchesComponent mentor selection', () => {
  let fixture: ComponentFixture<MatchesComponent>;
  let availableMatches: BehaviorSubject<Match[]>;
  let mentee: BehaviorSubject<Mentee | null>;
  let signedIn: BehaviorSubject<boolean>;
  let currentAssignment: BehaviorSubject<MentorAssignment | null | undefined>;
  let sharedMentor: BehaviorSubject<SharedProfileFields | null>;
  let relationshipStatus: BehaviorSubject<RelationshipStatus>;
  let matches: Match[];
  let dashboard: HTMLElement;
  let service: jasmine.SpyObj<MatchesService>;
  let storedLanguage: string | null;
  let documentLanguage: string;
  let documentDirection: string;

  const profile: Mentee = {
    email: 'mentee@example.test', firstName: 'Mentee', lastName: 'Example', status: 'active'
  };
  const savedProfile = (rank: number): Mentee => ({
    ...profile, selectedMatchId: `match-${rank}`, selectedMentorKey: `mentor-${rank}`, selectedMentorRank: rank
  });

  beforeEach(() => {
    matches = [1, 2, 3, 4, 5].map(rank => ({
      id: `match-${rank}`,
      menteeUid: 'mentee-a',
      mentorKey: `mentor-${rank}`,
      rank,
      matchScore: 100 - rank,
      mentorDisplayName: `Mentor${rank} Example`,
      mentorBio: { en: `Mentor biography ${rank}`, he: `על המנטור ${rank}` },
      mentorProfessionalBackground: `Professional background ${rank}`,
      mentorInterests: ['Community work', 'Hiking'],
      reasons: [`Shared experience ${rank}`],
      matchedAreas: ['Career development', 'Data analysis'],
      decision: 'pending',
      generatedAt: null
    }));
    availableMatches = new BehaviorSubject(matches);
    mentee = new BehaviorSubject<Mentee | null>(profile);
    signedIn = new BehaviorSubject(true);
    relationshipStatus = new BehaviorSubject<RelationshipStatus>('selected');
    currentAssignment = new BehaviorSubject<MentorAssignment | null | undefined>(undefined);
    sharedMentor = new BehaviorSubject<SharedProfileFields | null>(null);
    service = jasmine.createSpyObj<MatchesService>('MatchesService', ['getMyMatches', 'selectMentor']);
    service.getMyMatches.and.returnValue(availableMatches);
    service.selectMentor.and.resolveTo();
    storedLanguage = localStorage.getItem('ih2h-mentor-match-language');
    documentLanguage = document.documentElement.lang;
    documentDirection = document.documentElement.dir;

    TestBed.configureTestingModule({
      imports: [MatchesComponent],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: {} },
        { provide: MatchesService, useValue: service },
        {
          provide: MenteeService,
          useValue: {
            getMenteeSession: () => combineLatest([signedIn, mentee, relationshipStatus, currentAssignment, sharedMentor]).pipe(
              map(([signedIn, mentee, relationshipStatus, currentAssignment, sharedMentor]) => ({
                signedIn, mentee, relationshipStatus, sharedMentor,
                assignment: currentAssignment === undefined && mentee?.selectedMentorKey
                  ? { id: mentee.selectedMentorKey, menteeUid: 'mentee-a', matchId: mentee.selectedMatchId }
                  : currentAssignment ?? null
              }))
            )
          }
        }
      ]
    });
    TestBed.inject(LanguageService).setLanguage('en');
  });

  afterEach(() => {
    if (storedLanguage === null) {
      localStorage.removeItem('ih2h-mentor-match-language');
    } else {
      localStorage.setItem('ih2h-mentor-match-language', storedLanguage);
    }
    document.documentElement.lang = documentLanguage;
    document.documentElement.dir = documentDirection;
  });

  function render(): void {
    fixture = TestBed.createComponent(MatchesComponent);
    dashboard = fixture.nativeElement;
    fixture.detectChanges();
    tick(3000);
    fixture.detectChanges();
  }

  function displayedMentors(): string[] {
    return Array.from(dashboard.querySelectorAll<HTMLButtonElement>('.progress-dots button'), button => {
      button.click();
      fixture.detectChanges();
      return dashboard.querySelector('.mentor-details h2')!.textContent!.trim();
    });
  }

  function button(selector: string): HTMLButtonElement {
    return dashboard.querySelector<HTMLButtonElement>(selector)!;
  }

  function openConfirmation(): void {
    button('.actions .select').click();
    fixture.detectChanges();
  }

  it('promotes the next available mentor when an assignment removes a visible match', fakeAsync(() => {
    render();
    expect(displayedMentors()).toEqual(['Mentor1', 'Mentor2', 'Mentor3']);

    availableMatches.next(matches.filter(match => match.rank !== 2));
    fixture.detectChanges();

    expect(displayedMentors()).toEqual(['Mentor1', 'Mentor3', 'Mentor4']);
  }));

  it('displays all available mentors when fewer than three remain', fakeAsync(() => {
    availableMatches.next(matches.filter(match => match.rank === 2 || match.rank === 5));
    render();
    expect(displayedMentors()).toEqual(['Mentor2', 'Mentor5']);

    availableMatches.next([]);
    fixture.detectChanges();
    expect(displayedMentors()).toEqual([]);
    expect(dashboard.querySelector('.empty-state')).not.toBeNull();
  }));

  it('hides matches immediately and redirects if the session ends while the dashboard is open', fakeAsync(() => {
    const navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
    render();
    openConfirmation();

    signedIn.next(false);
    availableMatches.next([]);
    fixture.detectChanges();

    expect(navigate).toHaveBeenCalledOnceWith('/login', { replaceUrl: true });
    expect(dashboard.querySelector('.match-shell, .my-mentor, .empty-state, dialog')).toBeNull();
  }));

  it('shows only the selected lower-ranked mentor and preserves full-profile access', fakeAsync(() => {
    mentee.next(savedProfile(5));
    availableMatches.next(matches.map(match => match.rank === 5 ? { ...match, decision: 'selected' } : match));
    render();

    const mentor = dashboard.querySelector('.my-mentor')!;
    expect(mentor.querySelector('h1')?.textContent?.trim()).toBe('My Mentor');
    expect(mentor.querySelector('.my-mentor-header p')?.textContent?.trim()).toBe('Your selected mentor');
    expect(mentor.querySelector('#selected-mentor-name')?.textContent?.trim()).toBe('Mentor5 Example');
    expect(mentor.querySelector('.mentor-bio')?.textContent).toContain('Mentor biography 5');
    expect(mentor.querySelector('.professional-background')?.textContent).toContain('Professional background 5');
    expect(mentor.querySelector('.mentor-connections')?.textContent).toContain('Career development');
    expect(mentor.querySelector('.my-mentor-next h2')?.textContent).toBe('Your journey begins');
    const fullProfile = mentor.querySelector<HTMLDetailsElement>('.my-mentor-profile')!;
    expect(fullProfile.open).toBeFalse();
    (fullProfile.querySelector('summary') as HTMLElement).click();
    expect(fullProfile.open).toBeTrue();
    expect(fullProfile.textContent).toContain('Hiking');
    expect(fullProfile.textContent).toContain('Shared experience 5');
    expect(mentor.textContent).not.toContain('Mentor1');
    expect(dashboard.querySelector('.match-shell, .pagination, .mobile-floating-progress, .score, .mobile-status-chips, .actions')).toBeNull();
    expect(dashboard.querySelector('.mentor-success-dialog')).toBeNull();
  }));

  it('uses the assignment match over a legacy pointer and removes approved contact when it ends', fakeAsync(() => {
    mentee.next(savedProfile(1));
    currentAssignment.next({ id: 'mentor-3', menteeUid: 'mentee-a', mentorUid: 'mentor-uid', matchId: 'match-3', accessState: 'approved' });
    availableMatches.next(matches.map(match => match.id === 'match-3'
      ? { ...match, mentorUid: 'mentor-uid', decision: 'selected', matchedAreas: { en: ['Exact match area'], he: ['תחום מדויק'] } }
      : match));
    sharedMentor.next({ displayName: 'Approved Mentor', email: 'approved@example.test', sharedInterests: 'Legacy area',
      professionalBackgroundHe: 'רקע מקצועי מאושר' });
    render();
    expect(dashboard.querySelector('.my-mentor-card h2')?.textContent).toContain('Approved Mentor');
    expect(dashboard.querySelector('a[href="mailto:approved@example.test"]')).not.toBeNull();
    expect(dashboard.querySelector('.mentor-connections')?.textContent).toContain('Exact match area');
    expect(dashboard.querySelector('.mentor-connections')?.textContent).not.toContain('Legacy area');
    TestBed.inject(LanguageService).setLanguage('he');
    fixture.detectChanges();
    expect(dashboard.textContent).toContain('רקע מקצועי מאושר');
    expect(dashboard.querySelector('.mentor-connections')?.textContent).toContain('תחום מדויק');

    currentAssignment.next(null);
    sharedMentor.next(null);
    fixture.detectChanges();
    expect(dashboard.querySelector('a[href^="mailto:"]')).toBeNull();
    expect(dashboard.querySelector('.my-mentor-card')).toBeNull();
  }));

  it('updates My Mentor next steps for each relationship status in English and Hebrew', fakeAsync(() => {
    mentee.next(savedProfile(1));
    render();
    const panel = dashboard.querySelector('.my-mentor-next')!;
    const language = TestBed.inject(LanguageService);
    for (const [status, enHeading, enMessage, heHeading, heMessage] of [
      ['selected', 'Your journey begins', 'taking care of the next steps', 'המסע שלך מתחיל', 'דואג לצעדים הבאים'],
      ['pendingInvitation', 'Your journey begins', 'taking care of the next steps', 'המסע שלך מתחיל', 'דואג לצעדים הבאים'],
      ['invited', 'One step closer', "We've reached out to your mentor", 'עוד צעד לקראת ההיכרות', 'פנינו למנטור שלך'],
      ['connected', 'A new connection awaits', 'at your own pace', 'חיבור חדש בפתח', 'בקצב שמתאים לכם']
    ] as const) {
      relationshipStatus.next(status);
      language.setLanguage('en');
      fixture.detectChanges();
      expect(panel.querySelector('h2')?.textContent).toBe(enHeading);
      expect(panel.querySelector('p')?.textContent).toContain(enMessage);
      language.setLanguage('he');
      fixture.detectChanges();
      expect(panel.querySelector('h2')?.textContent).toBe(heHeading);
      expect(panel.querySelector('p')?.textContent).toContain(heMessage);
    }
  }));

  it('updates translated reasons without replacing the list items', fakeAsync(() => {
    matches[0].reasons = { en: ['Shared experience'], he: ['ניסיון משותף'] };
    render();
    const reason = dashboard.querySelector('.reasons-section li')!;
    expect(reason.textContent).toContain('Shared experience');
    TestBed.inject(LanguageService).setLanguage('he');
    fixture.detectChanges();
    expect(dashboard.querySelector('.reasons-section li')).toBe(reason);
    expect(reason.textContent).toContain('ניסיון משותף');
  }));

  it('names the mentor in an opaque confirmation dialog and can cancel without submitting', fakeAsync(() => {
    render();
    openConfirmation();

    const dialog = dashboard.querySelector<HTMLDialogElement>('dialog')!;
    expect(dialog.open).toBeTrue();
    expect(dialog.querySelector('.mentor-dialog-name')?.textContent?.trim()).toBe('Mentor1');
    expect(dialog.textContent).not.toContain('Example');
    expect(dialog.textContent).toContain('This selection is final');
    expect(getComputedStyle(dialog).backgroundColor).toBe('rgb(255, 255, 255)');
    TestBed.inject(LanguageService).setLanguage('he');
    fixture.detectChanges();
    expect(dialog.querySelector('.mentor-dialog-name')?.textContent?.trim()).toBe('Mentor1');
    expect(dialog.textContent).toContain('אישור בחירת המנטור');
    expect(dialog.textContent).not.toContain('Example');
    button('.selection-modal-actions button').click();
    fixture.detectChanges();
    expect(dashboard.querySelector('dialog')).toBeNull();
    expect(service.selectMentor).not.toHaveBeenCalled();
    expect(button('.actions .select').disabled).toBeFalse();
  }));

  it('guards a double-click and offers a one-time success dialog after the save', fakeAsync(() => {
    let complete!: () => void;
    service.selectMentor.and.returnValue(new Promise<void>(resolve => { complete = resolve; }));
    render();
    openConfirmation();

    expect(dashboard.querySelector('.mentor-success-dialog')).toBeNull();
    expect(service.selectMentor).not.toHaveBeenCalled();
    const confirm = button('.selection-modal-confirm');
    confirm.click();
    confirm.click();
    fixture.detectChanges();
    expect(service.selectMentor).toHaveBeenCalledOnceWith(matches[0]);
    expect(confirm.disabled).toBeTrue();
    expect(button('.selection-modal-actions button').disabled).toBeTrue();
    expect(button('.actions .select').disabled).toBeTrue();
    expect(dashboard.querySelector('.mentor-success-dialog')).toBeNull();

    complete();
    tick();
    fixture.detectChanges();
    expect(dashboard.querySelector('.my-mentor')).toBeNull();
    expect(dashboard.querySelector('.actions .select')).toBeNull();
    const success = dashboard.querySelector<HTMLDialogElement>('.mentor-success-dialog')!;
    expect(success.open).toBeTrue();
    expect(success.textContent).toContain('Your mentor selection has been saved!');
    expect(success.textContent).not.toContain('Example');
    expect(success.textContent).toContain('will coordinate the introduction and contact you');
    expect(success.querySelector('.mentor-success-check')?.textContent).toBe('✓');

    const language = TestBed.inject(LanguageService);
    language.setLanguage('he');
    fixture.detectChanges();
    expect(success.textContent).toContain('בחירת המנטור שלך נקלטה בהצלחה!');
    expect(success.textContent).not.toContain('Example');
    expect(success.querySelector('button')?.textContent).toContain('למנטור שלי');
    language.setLanguage('en');
    mentee.next(savedProfile(1));
    fixture.detectChanges();
    expect(button('.mentor-success-dialog button').textContent?.trim()).toBe('View my mentor');
    button('.mentor-success-dialog button').click();
    fixture.detectChanges();
    expect(dashboard.querySelector('.mentor-success-dialog')).toBeNull();
    expect(document.activeElement).toBe(dashboard.querySelector('#my-mentor-title'));
    expect(dashboard.querySelector('#selected-mentor-name')?.textContent).toContain('Mentor1 Example');
    expect(dashboard.querySelector('.actions .select')).toBeNull();

    mentee.next(profile);
    fixture.detectChanges();
    expect(dashboard.querySelector('.my-mentor')).toBeNull();
    expect(displayedMentors()).toEqual(['Mentor1', 'Mentor2', 'Mentor3']);
    expect(button('.actions .select').disabled).toBeFalse();
  }));

  it('opens My Mentor without a success dialog on reload and supports Hebrew RTL', fakeAsync(() => {
    let complete!: () => void;
    service.selectMentor.and.returnValue(new Promise<void>(resolve => { complete = resolve; }));
    render();
    openConfirmation();
    button('.selection-modal-confirm').click();
    fixture.destroy();

    mentee.next(savedProfile(3));
    complete();
    tick();
    render();

    expect(dashboard.querySelector('#selected-mentor-name')?.textContent?.trim()).toBe('Mentor3 Example');
    expect(dashboard.querySelector('.mentor-success-dialog')).toBeNull();
    expect(dashboard.querySelector('.actions .select')).toBeNull();

    TestBed.inject(LanguageService).setLanguage('he');
    fixture.detectChanges();
    const mentor = dashboard.querySelector('.my-mentor')!;
    expect(document.documentElement.dir).toBe('rtl');
    expect(mentor.querySelector('h1')?.textContent).toContain('המנטור שלי');
    expect(mentor.textContent).toContain('המנטור שבחרת');
    expect(mentor.textContent).toContain('על המנטור 3');
    expect(mentor.querySelector('.my-mentor-next h2')?.textContent).toBe('המסע שלך מתחיל');

    const frame = document.createElement('iframe');
    frame.style.width = '360px';
    document.body.appendChild(frame);
    try {
      const narrow = frame.contentDocument!;
      narrow.documentElement.dir = 'rtl';
      narrow.body.style.margin = '0';
      for (const style of document.head.querySelectorAll('style')) {
        narrow.head.appendChild(narrow.importNode(style, true));
      }
      narrow.body.appendChild(narrow.importNode(dashboard, true));
      const card = narrow.querySelector('.my-mentor-card')!;
      expect(frame.contentWindow!.getComputedStyle(card).direction).toBe('rtl');
      expect(card.getBoundingClientRect().width).toBeGreaterThan(0);
      expect(narrow.documentElement.scrollWidth).toBeLessThanOrEqual(360);
    } finally {
      frame.remove();
    }
  }));

  it('shows the saved mentor when a concurrent choice wins in another tab', fakeAsync(() => {
    service.selectMentor.and.rejectWith(new MenteeAlreadySelectedError());
    render();
    openConfirmation();
    button('.selection-modal-confirm').click();
    tick();
    mentee.next(savedProfile(2));
    fixture.detectChanges();

    expect(dashboard.querySelector('[role=alert]')?.textContent).toContain('Your final mentor selection has already been saved.');
    expect(dashboard.querySelector('#selected-mentor-name')?.textContent?.trim()).toBe('Mentor2 Example');
    expect(dashboard.querySelector('.mentor-success-dialog')).toBeNull();
    expect(dashboard.querySelector('.actions .select')).toBeNull();
  }));

  it('refreshes the available choices and shows the unavailable message when another mentee wins', fakeAsync(() => {
    service.selectMentor.and.rejectWith(new MentorUnavailableError());
    render();
    openConfirmation();
    button('.selection-modal-confirm').click();
    tick();
    availableMatches.next(matches.slice(1));
    fixture.detectChanges();

    expect(dashboard.querySelector('[role=alert]')?.textContent).toContain('This mentor is no longer available.');
    expect(dashboard.querySelector('.mentor-success-dialog')).toBeNull();
    expect(service.getMyMatches).toHaveBeenCalledTimes(2);
    expect(displayedMentors()).toEqual(['Mentor2', 'Mentor3', 'Mentor4']);
  }));

  it('keeps other candidates hidden if the selected mentor profile cannot be loaded', fakeAsync(() => {
    mentee.next(savedProfile(5));
    availableMatches.next(matches.slice(0, 3));
    render();

    expect(dashboard.querySelector('.my-mentor')?.textContent).toContain('Your selection is saved.');
    expect(dashboard.querySelector('.match-shell, .actions, .mentor-success-dialog')).toBeNull();
  }));

  it('closes an open success dialog when an admin clears the saved selection', fakeAsync(() => {
    render();
    openConfirmation();
    button('.selection-modal-confirm').click();
    mentee.next(savedProfile(1));
    tick();
    fixture.detectChanges();
    expect(dashboard.querySelector('.mentor-success-dialog')).not.toBeNull();

    mentee.next(profile);
    fixture.detectChanges();
    expect(dashboard.querySelector('.mentor-success-dialog, .my-mentor')).toBeNull();
    expect(button('.actions .select').disabled).toBeFalse();
  }));
});
