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
    expect(component.formatCreatedAt(undefined)).toBe('—');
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

  it('renders Hebrew controls and contains horizontal scrolling at a 360px viewport', async () => {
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
