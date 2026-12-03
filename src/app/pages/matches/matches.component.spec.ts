import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { BehaviorSubject } from 'rxjs';

import { Match } from '../../models/match.model';
import { Mentee } from '../../models/mentee.model';
import { AuthService } from '../../services/auth.service';
import { LanguageService } from '../../services/language.service';
import { MatchesService } from '../../services/matches.service';
import { MenteeService } from '../../services/mentee.service';
import { MatchesComponent } from './matches.component';

describe('MatchesComponent available mentors', () => {
  let fixture: ComponentFixture<MatchesComponent>;
  let availableMatches: BehaviorSubject<Match[]>;
  let mentee: BehaviorSubject<Mentee | null>;
  let matches: Match[];
  let dashboard: HTMLElement;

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
    mentee = new BehaviorSubject<Mentee | null>(null);

    TestBed.configureTestingModule({
      imports: [MatchesComponent],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: {} },
        { provide: LanguageService, useValue: { language: () => 'en', t: (key: string) => key } },
        { provide: MatchesService, useValue: { getMyMatches: () => availableMatches } },
        { provide: MenteeService, useValue: { getCurrentMentee: () => mentee } }
      ]
    });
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
    mentee.next({
      email: 'mentee@example.test',
      firstName: 'Mentee',
      lastName: 'Example',
      status: 'active',
      selectedMatchId: 'match-5',
      selectedMentorKey: 'mentor-5',
      selectedMentorRank: 5
    });
    availableMatches.next(matches.map(match => match.rank === 5 ? { ...match, decision: 'selected' } : match));
    render();

    expect(displayedMentors()).toEqual(['Mentor1', 'Mentor2', 'Mentor5']);
    expect(dashboard.querySelector('.mentor-selected-status')).not.toBeNull();
    expect(dashboard.querySelector('.actions .select')).toBeNull();
  }));
});
