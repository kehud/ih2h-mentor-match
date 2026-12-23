import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Timestamp } from 'firebase/firestore';
import { AdminDashboard, AdminMenteeRow } from '../../models/admin.model';
import { AdminService } from '../../services/admin.service';
import { AuthService } from '../../services/auth.service';
import { LanguageService } from '../../services/language.service';
import { AdminComponent } from './admin.component';

function mentee(id: string, extra: Partial<AdminMenteeRow> = {}): AdminMenteeRow {
  return {
    id, email: `${id}@example.test`, firstName: id, lastName: '', status: 'active',
    mentorName: null, mentorEmail: null, selectionStatus: 'waiting', assignedMentorKeys: [],
    ...extra
  };
}

describe('Admin cohorts', () => {
  const earlier = Timestamp.fromMillis(1_700_000_000_000);
  const later = Timestamp.fromMillis(1_800_000_000_000);
  const dashboard: AdminDashboard = {
    totalMentees: 4, selectedCount: 2, waitingCount: 2, assignedMentorsCount: 2,
    selectionPercentage: 50, neverLoggedInCount: 2, mentorRows: [], recentSelections: [],
    rows: [
      mentee('anna', { cohort: 'Pilot', createdAt: earlier, lastLoginAt: later, selectionStatus: 'selected' }),
      mentee('andrew', { cohort: ' Pilot ', createdAt: later, firstLoginAt: earlier,
        selectionStatus: 'selected', assignedMentorKeys: ['mentor-one', 'mentor-two'] }),
      mentee('amy', { cohort: 'Pilot' }),
      mentee('legacy')
    ]
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [AdminComponent],
      providers: [
        provideRouter([]),
        { provide: AuthService, useValue: {} },
        { provide: AdminService, useValue: {
          getDashboard: async () => dashboard,
          getMenteeName: (row: AdminMenteeRow) => row.firstName
        } }
      ]
    });
  });

  it('counts cohorts from loaded rows and keeps absent dates last when sorting', async () => {
    const component = TestBed.createComponent(AdminComponent).componentInstance;
    await component.refresh();
    expect(component.cohortStats).toEqual([
      { cohort: 'Pilot', total: 3, loggedIn: 2, selected: 2, assigned: 1 },
      { cohort: null, total: 1, loggedIn: 0, selected: 0, assigned: 0 }
    ]);
    component.cohortFilter = 'Pilot';
    component.toggleMenteeSort('createdAt');
    expect(component.filteredRows.map(row => row.id)).toEqual(['anna', 'andrew', 'amy']);
    component.toggleMenteeSort('createdAt');
    expect(component.filteredRows.map(row => row.id)).toEqual(['andrew', 'anna', 'amy']);
    component.searchTerm = 'and';
    component.setFilter('selected');
    expect(component.filteredRows.map(row => row.id)).toEqual(['andrew']);
    component.cohortFilter = null;
    component.searchTerm = '';
    component.setFilter('all');
    expect(component.filteredRows.map(row => row.id)).toEqual(['legacy']);
    expect(component.formatDate(undefined)).toBe('—');
    expect(component.formatDate(new Date(2026, 3, 5, 16, 30))).toBe('05/04/2026');
  });

  it('exports the same filtered and sorted rows with cohort and date columns', async () => {
    const component = TestBed.createComponent(AdminComponent).componentInstance;
    await component.refresh();
    const createUrl = spyOn(URL, 'createObjectURL').and.returnValue('blob:admin-test');
    spyOn(HTMLAnchorElement.prototype, 'click');
    component.cohortFilter = 'Pilot';
    component.setFilter('selected');
    component.searchTerm = 'an';
    component.toggleMenteeSort('createdAt');
    component.toggleMenteeSort('createdAt');
    await component.exportWorkbook();

    const blob = createUrl.calls.mostRecent().args[0] as Blob;
    const XLSX = await import('xlsx');
    const workbook = XLSX.read(await blob.arrayBuffer(), { cellDates: true });
    const [headers, ...rows] = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets['Mentees'], { header: 1 });
    expect(rows.map(row => row[0])).toEqual(['andrew', 'anna']);
    expect(headers.length).toBe(12);
    expect(rows[0][8]).toBe('Pilot');
    expect(Math.abs((rows[0][9] as Date).getTime() - later.toMillis())).toBeLessThanOrEqual(1000);
  });

  it('shares the cohort between keyboard-accessible tabs and filters verified relationship records', async () => {
    const mentor = {
      id: 'mentor-one', mentorFullName: 'Mentor One', mentorEmail: 'mentor@example.test',
      assignmentStatus: 'assigned' as const, assignedMenteeUid: 'andrew',
      assignedMenteeName: 'andrew', assignedMenteeEmail: 'andrew@example.test',
      activeMatchCount: 1, activeMatchCountsByCohort: new Map([[null, 1]])
    };
    const legacyMentor = {
      id: 'legacy-mentor', mentorFullName: 'Legacy Mentor',
      assignmentStatus: 'assigned' as const, assignedMenteeUid: 'legacy',
      assignedMenteeName: 'legacy', assignedMenteeEmail: 'legacy@example.test',
      activeMatchCount: 0, activeMatchCountsByCohort: new Map()
    };
    const getDashboard = spyOn(TestBed.inject(AdminService), 'getDashboard').and.resolveTo({
      ...dashboard,
      mentorRows: [mentor, legacyMentor],
      rows: [
        { ...dashboard.rows[0], selectedMentorKey: 'mentor-one', mentorName: mentor.mentorFullName, mentorEmail: mentor.mentorEmail },
        ...dashboard.rows.slice(1, 3),
        {
          ...dashboard.rows[3], selectionStatus: 'selected', selectedMentorKey: legacyMentor.id,
          assignedMentorKeys: [legacyMentor.id]
        }
      ]
    });
    const fixture = TestBed.createComponent(AdminComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    const cohort = page.querySelector<HTMLSelectElement>('#mentee-cohort')!;
    cohort.selectedIndex = 1;
    cohort.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    const mentees = page.querySelector<HTMLButtonElement>('#admin-tab-mentees')!;
    const mentors = page.querySelector<HTMLButtonElement>('#admin-tab-mentors')!;
    const relationships = page.querySelector<HTMLButtonElement>('#admin-tab-relationships')!;
    mentees.focus();
    mentees.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    fixture.detectChanges();
    expect(document.activeElement).toBe(mentors);
    expect(mentors.getAttribute('aria-selected')).toBe('true');
    expect(page.querySelector('#admin-panel-mentors tbody')?.textContent).toContain('Mentor One');
    expect(fixture.componentInstance.filteredMentorRows[0].assignmentStatus).toBe('assigned');

    relationships.click();
    fixture.detectChanges();
    const panel = page.querySelector('#admin-panel-relationships')!;
    expect(cohort.selectedOptions[0].textContent).toBe('Pilot');
    expect(panel.querySelectorAll('tbody tr').length).toBe(1);
    expect(panel.querySelector('tbody tr')?.textContent).toContain('Mentor One');
    expect(panel.querySelector('tbody tr')?.textContent).toContain('andrew');
    expect(panel.querySelector('tbody')?.textContent).not.toContain('anna');
    panel.querySelector<HTMLButtonElement>('tbody button[aria-label^="Details for"]')!.click();
    fixture.detectChanges();
    const detail = page.querySelector<HTMLDialogElement>('.record-dialog')!;
    expect(detail.open).toBeTrue();
    expect(detail.textContent).toContain('mentor@example.test');
    expect(panel.querySelector('tbody')?.textContent).not.toContain('mentor@example.test');
    detail.close();
    await fixture.whenStable();
    expect(fixture.componentInstance.relationshipCounters)
      .toEqual({ all: 1, selected: 1, pendingInvitation: 0, invited: 0, connected: 0 });

    const buttons = Array.from(panel.querySelectorAll<HTMLButtonElement>('.summary-card'));
    const invited = buttons.find(button => button.querySelector('span')?.textContent === 'Invited')!;
    invited.click();
    fixture.detectChanges();
    expect(invited.getAttribute('aria-pressed')).toBe('true');
    expect(panel.querySelectorAll('tbody tr').length).toBe(0);
    buttons[0].click();

    cohort.selectedIndex = 2;
    cohort.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(panel.querySelectorAll('tbody tr').length).toBe(1);
    expect(panel.querySelector('tbody tr')?.textContent).toContain('legacy');
    panel.querySelector<HTMLButtonElement>('tbody button[aria-label^="Details for"]')!.click();
    fixture.detectChanges();
    expect(detail.textContent).toContain('legacy-mentor');
    detail.close();
    expect(getDashboard).toHaveBeenCalledTimes(1);
  });

  it('approves and revokes profile access independently of invitation delivery', async () => {
    Object.assign(TestBed.inject(AuthService), { uid: 'operator' });
    const service = TestBed.inject(AdminService);
    service.setAssignmentAccess = jasmine.createSpy('setAssignmentAccess').and.resolveTo();
    service.queueInvitation = jasmine.createSpy('queueInvitation');
    const component = TestBed.createComponent(AdminComponent).componentInstance;
    const mentor: AdminDashboard['mentorRows'][number] = {
      id: 'mentor-one', mentorFullName: 'Mentor One', mentorEmail: 'mentor@example.test',
      assignmentStatus: 'assigned', assignedMenteeUid: 'anna',
      assignedMenteeName: 'anna', assignedMenteeEmail: 'anna@example.test',
      assignedAt: earlier, activeMatchCount: 1, activeMatchCountsByCohort: new Map()
    };
    component.dashboard = { ...dashboard, mentorRows: [mentor], rows: [
      mentee('anna', { selectedAt: earlier, assignedMentorKeys: [mentor.id], selectionStatus: 'selected' })
    ] };
    component.canApprove = true;
    let [row] = component.cohortRelationships;
    expect(component.canQueueInvitation(row)).toBeFalse();
    await component.changeAssignmentAccess(row);
    [row] = component.cohortRelationships;
    expect(component.canQueueInvitation(row)).toBeTrue();
    await component.changeAssignmentAccess(row);
    expect(component.canQueueInvitation(component.cohortRelationships[0])).toBeFalse();
    expect(service.setAssignmentAccess).toHaveBeenCalledWith(mentor.id, 'anna', earlier, 'approved', 'operator');
    expect(service.setAssignmentAccess).toHaveBeenCalledWith(mentor.id, 'anna', earlier, 'revoked', 'operator');
    expect(service.queueInvitation).not.toHaveBeenCalled();
  });

  it('keeps Details and hides the resend action after the mentor connects', async () => {
    const fixture = TestBed.createComponent(AdminComponent);
    const component = fixture.componentInstance;
    const mentor = {
      id: 'mentor-one', mentorFullName: 'Mentor One', mentorEmail: 'mentor@example.test',
      assignmentStatus: 'assigned' as const, assignedMenteeUid: 'anna',
      assignedMenteeName: 'anna', assignedMenteeEmail: 'anna@example.test',
      activeMatchCount: 1, activeMatchCountsByCohort: new Map(),
      accessState: 'approved' as const, invitationState: 'sent' as const, invitationId: 'sent-invitation', invitedAt: earlier,
      connectedMenteeUid: undefined as string | undefined
    };
    spyOn(TestBed.inject(AdminService), 'getDashboard').and.resolveTo({
      ...dashboard, mentorRows: [mentor],
      rows: [mentee('anna', {
        selectionStatus: 'selected', selectedMentorKey: mentor.id, assignedMentorKeys: [mentor.id],
        mentorName: mentor.mentorFullName, mentorEmail: mentor.mentorEmail
      })]
    });
    component.activeView = 'relationships';
    component.canApprove = true;
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const actions = fixture.nativeElement.querySelector('#admin-panel-relationships tbody td:last-child') as HTMLElement;
    expect(actions.textContent).toContain('Resend Invitation');
    mentor.connectedMenteeUid = 'anna';
    fixture.detectChanges();
    expect(actions.textContent).not.toContain('Resend Invitation');
    expect(actions.textContent).toContain('Details');
  });

  it('opens the clicked mentee’s recommendations and match reason in native dialogs', async () => {
    const service = TestBed.inject(AdminService);
    const getTopMatches = jasmine.createSpy('getTopMatches').and.callFake(async (uid: string) => ({
      topMatches: Array.from({ length: 4 }, (_, index) => ({
        id: `${uid}-${index}`, mentorKey: `mentor-${index}`, rank: index + 1,
        mentorFullName: `Recommendation for ${uid}`, mentorEmail: null,
        matchScore: 90, decision: 'pending', isSelected: false, isUnavailable: false
      })),
      matchDetailsById: new Map([[`${uid}-0`, {
        reasons: { en: ['Shared goals'], he: [] },
        matchedAreas: { en: [], he: [] }
      }]])
    }));
    service.getTopMatches = getTopMatches;
    const fixture = TestBed.createComponent(AdminComponent);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const page = fixture.nativeElement as HTMLElement;
    const open = page.querySelector<HTMLButtonElement>('button[aria-label="View Top 3 for anna"]')!;
    const dialog = page.querySelector<HTMLDialogElement>('.top-matches-dialog')!;
    open.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(getTopMatches).toHaveBeenCalledOnceWith('anna', dashboard.mentorRows);
    expect(dialog.open).toBeTrue();
    expect(dialog.querySelector('h2')?.textContent).toContain('anna');
    expect(dialog.querySelectorAll('tbody tr').length).toBe(3);
    dialog.querySelector<HTMLButtonElement>('.additional-matches')!.click();
    fixture.detectChanges();
    expect(dialog.querySelectorAll('tbody tr').length).toBe(4);

    dialog.querySelector<HTMLButtonElement>('.match-reason-button')!.click();
    fixture.detectChanges();
    const reason = page.querySelector<HTMLDialogElement>('.match-reason-modal')!;
    expect(reason.open).toBeTrue();
    expect(reason.textContent).toContain('Shared goals');
    reason.close();
    dialog.close();
  });

  it('renders Hebrew controls and keeps mentee table scrolling inside a 360px viewport', async () => {
    const language = TestBed.inject(LanguageService);
    const original = language.language();
    const fixture = TestBed.createComponent(AdminComponent);
    const frame = document.createElement('iframe');
    frame.style.width = '360px';
    document.body.appendChild(frame);
    try {
      language.setLanguage('he');
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();

      const narrow = frame.contentDocument!;
      narrow.documentElement.dir = 'rtl';
      narrow.body.style.margin = '0';
      for (const style of document.head.querySelectorAll('style')) {
        narrow.head.appendChild(narrow.importNode(style, true));
      }
      narrow.body.appendChild(narrow.importNode(fixture.nativeElement, true));
      const table = narrow.querySelector<HTMLElement>('.mentee-scroll')!;
      const controls = narrow.querySelector<HTMLElement>('.mentee-controls')!;
      expect(narrow.querySelector('#mentee-cohort')?.textContent).toContain('כל המחזורים');
      expect(narrow.querySelector('.cohort-table')?.textContent).toContain('לא צוין');
      expect(frame.contentWindow!.getComputedStyle(table).direction).toBe('rtl');
      expect(frame.contentWindow!.getComputedStyle(controls).flexDirection).toBe('column');
      expect(table.scrollWidth).toBeGreaterThan(table.clientWidth);
      expect(narrow.documentElement.scrollWidth).toBeLessThanOrEqual(360);

      language.setLanguage('en');
      fixture.detectChanges();
      frame.style.width = '1280px';
      narrow.documentElement.dir = 'ltr';
      narrow.body.replaceChildren(narrow.importNode(fixture.nativeElement, true));
      const desktopTable = narrow.querySelector<HTMLElement>('.mentee-scroll')!;
      const desktopControls = narrow.querySelector<HTMLElement>('.mentee-controls')!;
      expect(narrow.querySelector('#mentee-cohort')?.textContent).toContain('All cohorts');
      expect(frame.contentWindow!.getComputedStyle(desktopTable).direction).toBe('ltr');
      expect(frame.contentWindow!.getComputedStyle(desktopControls).flexDirection).toBe('row');
      expect(desktopTable.scrollWidth).toBe(desktopTable.clientWidth);
    } finally {
      frame.remove();
      language.setLanguage(original);
      fixture.detectChanges();
    }
  });
});
