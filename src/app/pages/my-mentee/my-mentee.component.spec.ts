import { TestBed } from '@angular/core/testing';
import { Auth } from '@angular/fire/auth';
import { Firestore } from '@angular/fire/firestore';
import { provideRouter } from '@angular/router';
import { AuthService } from '../../services/auth.service';
import { LanguageService } from '../../services/language.service';
import { MyMenteeComponent } from './my-mentee.component';

describe('My Mentee profile layout', () => {
  it('uses the shared branded header and profile card and hides unavailable fields', () => {
    spyOn(MyMenteeComponent.prototype, 'ngOnInit').and.stub();
    TestBed.configureTestingModule({
      imports: [MyMenteeComponent],
      providers: [
        provideRouter([]),
        { provide: Auth, useValue: {} },
        { provide: Firestore, useValue: {} },
        { provide: AuthService, useValue: {} }
      ]
    });
    const language = TestBed.inject(LanguageService);
    const original = language.language();
    language.setLanguage('en');
    try {
      const fixture = TestBed.createComponent(MyMenteeComponent);
      const page = fixture.nativeElement as HTMLElement;
      fixture.componentInstance.profile.set({ displayName: 'Jordan Demo' });
      fixture.detectChanges();

      expect(page.querySelector('header.topbar .brand-mark')?.getAttribute('src')).toBe('assets/ih2h-logo.png');
      expect(page.querySelector('header.topbar .brand')?.getAttribute('href')).toBe('/my-mentee');
      expect(page.querySelector('.my-mentor-header h2')?.textContent).toBe('Jordan Demo');
      expect(page.querySelector<HTMLElement>('.my-mentor-card .my-mentor-body')?.hidden).toBeTrue();

      fixture.componentInstance.profile.set({
        displayName: 'Jordan Demo', goals: 'Practice interviewing', sharedInterests: 'Design\nCycling'
      });
      fixture.detectChanges();
      expect([...page.querySelectorAll('.mentor-connections .area-pills span')].map(tag => tag.textContent))
        .toEqual(['Design', 'Cycling']);
      const details = page.querySelector<HTMLDetailsElement>('.my-mentor-profile');
      expect(details?.open).toBeFalse();
      expect(details?.textContent).toContain('Practice interviewing');
      expect(page.querySelector('.portal-language')).toBeNull();
      expect(page.querySelector('.shared-contact')).toBeNull();
      expect(details?.textContent).not.toContain('Interests');
    } finally {
      language.setLanguage(original);
    }
  });
});
