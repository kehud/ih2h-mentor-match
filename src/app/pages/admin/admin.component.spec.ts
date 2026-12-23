import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { AdminComponent } from './admin.component';
import { AdminService } from '../../services/admin.service';
import { AuthService } from '../../services/auth.service';
import { LanguageService } from '../../services/language.service';
import { AdminTopMatch } from '../../models/admin.model';

describe('AdminComponent match removal', () => {
  let component: AdminComponent;
  let service: jasmine.SpyObj<AdminService>;
  let match: AdminTopMatch;

  beforeEach(async () => {
    service = jasmine.createSpyObj<AdminService>('AdminService', ['getDashboard', 'getTopMatches', 'removeMatch']);
    match = {
      id: 'match-a', mentorKey: 'mentor-a', rank: 1, mentorFullName: 'Mentor A', mentorEmail: null,
      matchScore: 90, decision: 'pending', isSelected: false, isUnavailable: false
    };
    service.getDashboard.and.resolveTo({
      totalMentees: 1, selectedCount: 0, waitingCount: 1, assignedMentorsCount: 0,
      selectionPercentage: 0, neverLoggedInCount: 1, recentSelections: [],
      rows: [{
        id: 'mentee-a', email: 'mentee@example.test', firstName: 'Mentee', lastName: 'A',
        status: 'active', assignedMentorKeys: [], selectionStatus: 'waiting',
        mentorName: null, mentorEmail: null
      }],
      mentorRows: [{
        id: 'mentor-a', assignmentStatus: 'available', activeMatchCount: 1,
        activeMatchCountsByCohort: new Map([[null, 1]]),
        assignedMenteeUid: null, assignedMenteeName: null, assignedMenteeEmail: null
      }]
    });
    service.getTopMatches.and.resolveTo({
      topMatches: [match, { ...match, id: 'match-b', mentorKey: 'mentor-b' }],
      matchDetailsById: new Map([['match-a', {
        reasons: { en: ['Reason'], he: [] },
        matchedAreas: { en: [], he: [] }
      }]])
    });
    service.removeMatch.and.resolveTo();
    TestBed.configureTestingModule({ providers: [
      { provide: AdminService, useValue: service },
      { provide: AuthService, useValue: {} },
      { provide: Router, useValue: {} },
      { provide: LanguageService, useValue: {} }
    ] });
    component = TestBed.runInInjectionContext(() => new AdminComponent());
    await component.refresh();
    await component.openTop5('mentee-a');
    spyOn(window, 'confirm').and.returnValue(true);
  });

  afterEach(async () => { await component.refresh(); });

  it('confirms and removes only the successful match from the cached list and details', async () => {
    component.openMatchReason(match);
    await component.removeMatch('mentee-a', match);
    expect(window.confirm).toHaveBeenCalled();
    expect(service.removeMatch).toHaveBeenCalledOnceWith('mentee-a', match);
    expect(component.getTop5Matches('mentee-a')?.map(item => item.id)).toEqual(['match-b']);
    expect(component.getTopMatchDetails('match-a')).toBeUndefined();
    expect(component.selectedTop5Match).toBeNull();
    expect(service.getTopMatches).toHaveBeenCalledTimes(1);
    expect(service.getDashboard).toHaveBeenCalledTimes(1);
  });

  it('does nothing when confirmation is cancelled', async () => {
    (window.confirm as jasmine.Spy).and.returnValue(false);
    await component.removeMatch('mentee-a', match);
    expect(service.removeMatch).not.toHaveBeenCalled();
    expect(component.getTop5Matches('mentee-a')?.length).toBe(2);
  });

  it('verifies current state through the service even if the dashboard says assigned', async () => {
    match.isSelected = true;
    match.isUnavailable = true;
    component.dashboard!.rows[0].selectedMatchId = match.id;
    component.dashboard!.mentorRows[0].assignmentStatus = 'assigned';
    // The service transaction sees the current unassigned state and succeeds.
    await component.removeMatch('mentee-a', match);
    expect(window.confirm).toHaveBeenCalled();
    expect(service.removeMatch).toHaveBeenCalledOnceWith('mentee-a', match);
    expect(component.getTop5Matches('mentee-a')?.length).toBe(1);
  });

  it('reports a current assignment and retains the match', async () => {
    service.removeMatch.and.rejectWith(new Error('Cannot remove this match: the mentor is already selected or assigned.'));
    await component.removeMatch('mentee-a', match);
    expect(component.top5StatusError).toContain('already selected or assigned');
    expect(component.getTop5Matches('mentee-a')?.length).toBe(2);
  });

  it('hides an unassigned mentor after removing their last active match', async () => {
    await component.removeMatch('mentee-a', match);
    expect(component.dashboard!.mentorRows.length).toBe(0);
  });

  it('keeps a mentor who still appears in another mentee match', async () => {
    const mentor = component.dashboard!.mentorRows[0];
    mentor.activeMatchCount = 2;
    mentor.activeMatchCountsByCohort.set('Pilot', 1);
    component.cohortFilter = null;
    expect(component.filteredMentorRows.map(row => row.id)).toEqual(['mentor-a']);
    await component.removeMatch('mentee-a', match);
    expect(mentor.activeMatchCount).toBe(1);
    expect(component.filteredMentorRows).toEqual([]);
    component.cohortFilter = 'Pilot';
    expect(component.filteredMentorRows.map(row => row.id)).toEqual(['mentor-a']);
  });

  it('keeps the match on failure and reports the error', async () => {
    service.removeMatch.and.rejectWith({ code: 'permission-denied' });
    await component.removeMatch('mentee-a', match);
    expect(component.getTop5Matches('mentee-a')?.length).toBe(2);
    expect(component.top5StatusError).toContain('updated Firestore rules are deployed');
    expect(component.removingTop5MatchId).toBeNull();
  });

  it('waits for successful deletion and prevents repeated requests', async () => {
    let finish!: () => void;
    service.removeMatch.and.returnValue(new Promise<void>(resolve => { finish = resolve; }));
    const pending = component.removeMatch('mentee-a', match);
    expect(component.getTop5Matches('mentee-a')?.length).toBe(2);
    await component.removeMatch('mentee-a', match);
    expect(service.removeMatch).toHaveBeenCalledTimes(1);
    finish();
    await pending;
    expect(component.getTop5Matches('mentee-a')?.length).toBe(1);
  });
});
