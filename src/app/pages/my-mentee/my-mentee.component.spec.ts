import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { Auth } from '@angular/fire/auth';
import { Firestore } from '@angular/fire/firestore';
import { provideRouter } from '@angular/router';
import { AuthService } from '../../services/auth.service';
import { LanguageService } from '../../services/language.service';
import { MyMenteeComponent } from './my-mentee.component';

describe('My Mentee profile layout', () => {
  it('uses the shared branded header and profile card and hides unavailable fields', fakeAsync(() => {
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
      fixture.detectChanges();
      const overlay = page.querySelector('.auth-transition-overlay')!;
      expect(overlay.getAttribute('aria-hidden')).toBe('false');
      expect(overlay.textContent).toContain('Loading your mentee profile...');
      expect(overlay.querySelector('.loading-spinner')).not.toBeNull();

      fixture.componentInstance.state.set('ready');
      fixture.componentInstance.profile.set({ displayName: 'Jordan Demo' });
      fixture.detectChanges();

      // A fast profile load stays covered for the shared 2.5-second minimum.
      tick(2499);
      fixture.detectChanges();
      expect(overlay.getAttribute('aria-hidden')).toBe('false');
      tick(1);
      fixture.detectChanges();
      expect(overlay.getAttribute('aria-hidden')).toBe('true');
      expect(page.querySelector('h1#my-mentee-title')?.textContent).toBe('My Mentee');
      expect(getComputedStyle(page.querySelector('header.topbar')!).position).toBe('sticky');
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
      expect(page.querySelector('.my-mentor-card')?.textContent).not.toContain('Languages');
      expect(page.querySelector('.my-mentor-card')?.textContent).not.toContain('Cohort');
      expect(page.querySelector('.shared-contact')).toBeNull();
      expect(details?.textContent).not.toContain('Interests');
      fixture.componentInstance.profile.set({
        displayName: 'Jordan Demo', cohort: 'Pilot cohort', languages: ['עברית', 'English'],
        professionalBackgroundEn: 'English background',
        professionalBackgroundHe: 'רקע משותף', phone: '00 972 (50) 123-4567', email: 'approved@example.test'
      });
      language.setLanguage('he');
      fixture.detectChanges();
      expect(page.textContent).toContain('רקע משותף');
      expect(page.querySelector('.my-mentor-card')?.textContent).toContain('Pilot cohort');
      expect(page.querySelector('.my-mentor-card')?.textContent).toContain('עברית, English');
      expect(page.textContent).not.toContain('English background');
      const contacts = [...page.querySelectorAll('.shared-contact a')];
      expect(contacts.map(link => link.getAttribute('href')))
        .toEqual(['https://wa.me/972501234567', 'mailto:approved@example.test']);
      expect(contacts[0].textContent).toContain('וואטסאפ');
      expect(contacts[0].classList.contains('contact-primary')).toBeTrue();

      expect(contacts[1].classList.contains('contact-secondary')).toBeTrue();
      const mainContact = page.querySelector('.shared-contact')!;
      expect(mainContact.textContent).not.toContain('approved@example.test');
      expect(mainContact.textContent).not.toContain('+972501234567');
      const contactDetails = page.querySelector<HTMLDetailsElement>('.my-mentor-profile')!;
      expect(contactDetails.open).toBeFalse();
      contactDetails.open = true;
      expect(contactDetails.querySelector('.contact-details')?.textContent).toContain('approved@example.test');
      expect(contactDetails.querySelector('.contact-details')?.textContent).toContain('+972501234567');

      language.setLanguage('en');
      for (const phone of ['050-123-4567', '+972 50 123 4567']) {
        fixture.componentInstance.profile.set({ displayName: 'Jordan Demo', phone, email: 'approved@example.test' });
        fixture.detectChanges();
        expect([...page.querySelectorAll('.shared-contact a')].map(link => link.getAttribute('href')))
          .toEqual(['https://wa.me/972501234567', 'mailto:approved@example.test']);
      }
      for (const phone of ['020 1234 5678', '050123456', '972501234567']) {
        fixture.componentInstance.profile.set({ displayName: 'Jordan Demo', phone, email: 'approved@example.test' });
        fixture.detectChanges();
        expect([...page.querySelectorAll('.shared-contact a')].map(link => link.getAttribute('href')))
          .toEqual(['mailto:approved@example.test']);
      }
      fixture.componentInstance.state.set('loading');
      fixture.detectChanges();
      tick(4000);
      fixture.detectChanges();
      expect(overlay.getAttribute('aria-hidden')).toBe('false');
      fixture.componentInstance.state.set('ready');
      fixture.detectChanges();
      expect(overlay.getAttribute('aria-hidden')).toBe('true');
    } finally {
      language.setLanguage(original);
    }
  }));
});
