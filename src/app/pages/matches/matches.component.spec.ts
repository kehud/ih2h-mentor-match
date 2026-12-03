import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';

import { Match } from '../../models/match.model';
import { Mentee } from '../../models/mentee.model';
import { AuthService } from '../../services/auth.service';
import { LanguageService } from '../../services/language.service';
import { MatchesService, MenteeAlreadySelectedError, MentorUnavailableError } from '../../services/matches.service';
import { MenteeService } from '../../services/mentee.service';
import { MatchesComponent } from './matches.component';

describe('MatchesComponent mentor selection', () => {
  let fixture: ComponentFixture<MatchesComponent>;
  let availableMatches: BehaviorSubject<Match[]>;
  let mentee: BehaviorSubject<Mentee | null>;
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
      menteeId: 'mentee-a',
      mentorKey: `mentor-${rank}`,
      rank,
      matchScore: 100 - rank,
      mentorDisplayName: `Mentor${rank} Example`,
      mentorBio: '',
      mentorProfessionalBackground: '',
      mentorInterests: [],
      reasons: [],
      matchedAreas: [],
      decision: 'pending',
      generatedAt: null
    }));
    availableMatches = new BehaviorSubject(matches);
    mentee = new BehaviorSubject<Mentee | null>(profile);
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
        { provide: MenteeService, useValue: { getCurrentMentee: () => mentee } }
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
    tick(2500);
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

  it('keeps an existing lower-ranked selection visible and locked', fakeAsync(() => {
    mentee.next(savedProfile(5));
    availableMatches.next(matches.map(match => match.rank === 5 ? { ...match, decision: 'selected' } : match));
    render();

    expect(dashboard.querySelector('.mentor-details h2')?.textContent?.trim()).toBe('Mentor5');
    expect(dashboard.querySelector('.selection-confirmation h2')?.textContent?.trim()).toBe('Mentor5 Example');
    expect(displayedMentors()).toEqual(['Mentor1', 'Mentor2', 'Mentor5']);
    expect(dashboard.querySelector('.mentor-selected-status')).not.toBeNull();
    expect(dashboard.querySelector('.actions .select')).toBeNull();
  }));

  it('requires confirmation, guards a double-click, and keeps the controls locked until the profile arrives', fakeAsync(() => {
    let complete!: () => void;
    service.selectMentor.and.returnValue(new Promise<void>(resolve => { complete = resolve; }));
    render();
    openConfirmation();

    expect(dashboard.querySelector('[role=dialog]')?.textContent).toContain('This selection is final');
    expect(service.selectMentor).not.toHaveBeenCalled();
    const confirm = button('.selection-modal-confirm');
    confirm.click();
    confirm.click();
    fixture.detectChanges();
    expect(service.selectMentor).toHaveBeenCalledOnceWith(matches[0]);
    expect(confirm.disabled).toBeTrue();
    expect(button('.selection-modal-actions button').disabled).toBeTrue();
    expect(button('.actions .select').disabled).toBeTrue();

    complete();
    tick();
    fixture.detectChanges();
    expect(dashboard.querySelector('.selection-confirmation')).toBeNull();
    expect(dashboard.querySelector('.actions .select')).toBeNull();

    mentee.next(savedProfile(1));
    fixture.detectChanges();
    expect(dashboard.querySelector('.selection-confirmation')?.textContent).toContain('We’re here for you.');
    expect(dashboard.querySelector('.actions .select')).toBeNull();

    mentee.next(profile);
    fixture.detectChanges();
    expect(dashboard.querySelector('.selection-confirmation')).toBeNull();
    expect(button('.actions .select').disabled).toBeFalse();
  }));

  it('restores confirmation from the saved profile after recreating the page during submission', fakeAsync(() => {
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

    expect(dashboard.querySelector('.selection-confirmation h1')?.textContent).toContain('Your mentor selection has been saved!');
    expect(dashboard.querySelector('.selection-confirmation h2')?.textContent?.trim()).toBe('Mentor3 Example');
    expect(dashboard.querySelector('.mentor-details h2')?.textContent?.trim()).toBe('Mentor3');
    expect(dashboard.querySelector('.actions .select')).toBeNull();

    TestBed.inject(LanguageService).setLanguage('he');
    fixture.detectChanges();
    const confirmation = dashboard.querySelector('.selection-confirmation')!;
    expect(confirmation.querySelector('h1')?.textContent).toContain('בחירת המנטור שלך נקלטה בהצלחה!');
    for (const line of [
      'הבחירה שלך נשמרה במערכת וזמינה לצוות תוכנית המנטורים.',
      'הצוות יתאם את המשך התהליך וייצור איתך קשר בהמשך.',
      'אין צורך לבצע פעולה נוספת כרגע.',
      'אנחנו כאן בשבילך.'
    ]) {
      expect(confirmation.textContent).toContain(line);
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
    expect(dashboard.querySelector('.selection-confirmation h2')?.textContent?.trim()).toBe('Mentor2 Example');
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
    expect(service.getMyMatches).toHaveBeenCalledTimes(2);
    expect(displayedMentors()).toEqual(['Mentor2', 'Mentor3', 'Mentor4']);
  }));
});
