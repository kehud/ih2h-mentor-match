import { Location } from '@angular/common';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Auth } from '@angular/fire/auth';
import { ActivatedRoute, Router, provideRouter } from '@angular/router';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectAuthEmulator, initializeAuth, inMemoryPersistence } from 'firebase/auth';

import { LanguageService } from '../../services/language.service';
import { PasswordSetupComponent } from './password-setup.component';

describe('Password setup handoff', () => {
  const languageKey = 'ih2h-mentor-match-language';
  const loginHref = '/preview/login';
  const code = 'test-reset-code';
  let fixture: ComponentFixture<PasswordSetupComponent>;
  let app: ReturnType<typeof initializeApp>;
  let auth: ReturnType<typeof initializeAuth>;
  let navigate: jasmine.Spy<Router['navigateByUrl']>;
  let initializeSetup: jasmine.Spy<PasswordSetupComponent['ngOnInit']>;
  let fetch: jasmine.Spy<typeof window.fetch>;
  let firebaseError: string | undefined;
  let authRequests: Record<string, unknown>[];
  let routeData: Record<string, unknown>;
  let historyState: unknown;
  let originalUrl: string;
  let originalState: unknown;
  let originalLanguage: string | null;
  let originalDirection: string;
  let originalDocumentLanguage: string;

  beforeEach(async () => {
    originalUrl = window.location.href;
    originalState = history.state;
    originalLanguage = localStorage.getItem(languageKey);
    originalDirection = document.documentElement.dir;
    originalDocumentLanguage = document.documentElement.lang;
    routeData = {};
    historyState = { navigationId: 1 };
    firebaseError = undefined;
    authRequests = [];

    fetch = spyOn(window, 'fetch').and.callFake(async (input, options) => {
      const url = new URL(String(input));
      expect(url.origin).toBe('http://127.0.0.1:9099');
      expect(url.pathname).toMatch(/accounts:(resetPassword|sendOobCode)$/);
      const request = JSON.parse(String(options?.body));
      authRequests.push(request);
      const email = 'fixture@example.test';
      return firebaseError
        ? new Response(JSON.stringify({ error: { message: firebaseError } }), { status: 400 })
        : new Response(JSON.stringify({ requestType: 'PASSWORD_RESET', email }), { status: 200 });
    });

    // Keep Firebase heartbeat storage in memory too, so IndexedDB cannot outlive the app.
    spyOnProperty(window, 'indexedDB', 'get').and.stub();
    app = initializeApp({ apiKey: 'emulator-key' }, 'password-setup-spec');
    auth = initializeAuth(app, { persistence: inMemoryPersistence });
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    await auth.authStateReady();
    TestBed.configureTestingModule({
      imports: [PasswordSetupComponent],
      providers: [
        provideRouter([]),
        { provide: Auth, useValue: auth }
      ]
    });
    const location = TestBed.inject(Location);
    spyOn(location, 'prepareExternalUrl').and.callThrough().withArgs('/login').and.returnValue(loginHref);
    spyOn(location, 'getState').and.callFake(() => historyState);
    spyOn(location, 'replaceState').and.callFake((_path, _query, state) => {
      historyState = state;
      history.replaceState(state, '', window.location.pathname);
    });
    navigate = spyOn(TestBed.inject(Router), 'navigateByUrl').and.resolveTo(true);
    initializeSetup = spyOn(PasswordSetupComponent.prototype, 'ngOnInit').and.callThrough();
    TestBed.inject(LanguageService).setLanguage('en');
  });

  afterEach(async () => {
    history.replaceState(originalState, '', originalUrl);
    if (originalLanguage === null) localStorage.removeItem(languageKey);
    else localStorage.setItem(languageKey, originalLanguage);
    document.documentElement.dir = originalDirection;
    document.documentElement.lang = originalDocumentLanguage;
    fixture?.destroy();
    await deleteApp(app);
  });

  async function render(resetLink = true): Promise<PasswordSetupComponent> {
    Object.assign(TestBed.inject(ActivatedRoute).snapshot.data, routeData);
    if (resetLink) {
      history.replaceState(historyState, '', window.location.pathname +
        '#mode=resetPassword&oobCode=' + code + '&apiKey=emulator-key');
    }
    fixture = TestBed.createComponent(PasswordSetupComponent);
    fixture.detectChanges();
    await initializeSetup.calls.mostRecent().returnValue;
    fixture.detectChanges();
    return fixture.componentInstance;
  }

  function enterValidPassword(component: PasswordSetupComponent): void {
    component.password = component.confirm = 'temporary-password-123';
  }

  async function saveThroughRedirect(component: PasswordSetupComponent, redirectText: string): Promise<void> {
    const handoff = spyOn(component as unknown as {
      completeLoginHandoff(state: { passwordSetupComplete: boolean }): Promise<void>;
    }, 'completeLoginHandoff').and.callThrough();
    jasmine.clock().install();
    try {
      await component.save();
      fixture.detectChanges();
      expect(component.state()).toBe('complete');
      expect(fixture.nativeElement.querySelector('.setup-spinner')).not.toBeNull();
      expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain(redirectText);
      expect(fixture.nativeElement.querySelector('.setup-login-link').getAttribute('href')).toBe(loginHref);
      jasmine.clock().tick(2999);
      expect(handoff).not.toHaveBeenCalled();
      expect(navigate).not.toHaveBeenCalled();
      jasmine.clock().tick(1);
      expect(handoff).toHaveBeenCalledTimes(1);
      await handoff.calls.mostRecent().returnValue;
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('.setup-spinner')).toBeNull();
    } finally {
      jasmine.clock().uninstall();
    }
  }

  it('keeps a saved password confirmed when the router rejects and on refresh of the same entry', async () => {
    navigate.and.callFake(async () => {
      historyState = { navigationId: 1 };
      throw new Error('Login chunk unavailable');
    });
    const component = await render();
    enterValidPassword(component);
    await saveThroughRedirect(component, 'Taking you to login…');
    fixture.detectChanges();

    expect(navigate).toHaveBeenCalledOnceWith('/login', {
      replaceUrl: true, state: { passwordSetupComplete: true }
    });
    expect(component.state()).toBe('complete');
    expect(component.issue()).toBeNull();
    expect(component.password).toBe('');
    expect(fixture.nativeElement.querySelector('form')).toBeNull();
    expect(fixture.nativeElement.querySelector('.setup-login-link').getAttribute('href')).toBe(loginHref);
    expect(fixture.nativeElement.textContent).toContain('Your password is ready.');

    fixture.destroy();
    await render(false);
    expect(fixture.nativeElement.textContent).toContain('Your password is ready.');
    expect(authRequests.filter(request => request['newPassword']).length).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('shows a sign-out retry as part of the success state when a session cannot be cleared', async () => {
    spyOn(auth, 'signOut').and.rejectWith(new Error('Session storage unavailable'));
    const component = await render();
    enterValidPassword(component);
    await saveThroughRedirect(component, 'Taking you to login…');
    fixture.detectChanges();

    expect(component.state()).toBe('complete');
    expect(component.issue()).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('retry signing out');
    expect(fixture.nativeElement.querySelector('.setup-login-link').getAttribute('href')).toBe(loginHref);
  });

  for (const error of ['INVALID_OOB_CODE', 'EXPIRED_OOB_CODE']) {
    it(`offers a direct login link when Firebase returns ${error}`, async () => {
      firebaseError = error;
      const component = await render();

      expect(component.state()).toBe('invalid');
      expect(fixture.nativeElement.querySelector('a.back-link').getAttribute('href')).toBe(loginHref);
      expect(fixture.nativeElement.querySelector('a[href$="/forgot-password"]')).not.toBeNull();
      expect(navigate).not.toHaveBeenCalled();
    });
  }

  it('sends Firebase the current origin and the Angular base path for recovery', async () => {
    routeData['requestPassword'] = true;
    const component = await render(false);
    component.email = 'fixture@example.test';
    await component.sendRecovery();

    expect(component.state()).toBe('requested');
    expect(authRequests).toEqual([jasmine.objectContaining({
      requestType: 'PASSWORD_RESET', continueUrl: window.location.origin + loginHref, canHandleCodeInApp: false
    })]);
  });

  it('keeps the Hebrew success link visible at a 360px mobile viewport when navigation is cancelled', async () => {
    navigate.and.resolveTo(false);
    const component = await render();
    TestBed.inject(LanguageService).setLanguage('he');
    enterValidPassword(component);
    await saveThroughRedirect(component, 'מעבר למסך ההתחברות…');
    fixture.detectChanges();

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
      narrow.body.appendChild(narrow.importNode(fixture.nativeElement, true));
      const link = narrow.querySelector<HTMLAnchorElement>('.setup-login-link')!;
      expect(narrow.querySelector('[role=status]')?.textContent).toContain('הסיסמה נשמרה.');
      expect(link.textContent?.trim()).toBe('מעבר להתחברות');
      expect(link.getAttribute('href')).toBe(loginHref);
      expect(link.getBoundingClientRect().width).toBeGreaterThan(0);
      expect(narrow.documentElement.scrollWidth).toBeLessThanOrEqual(360);
    } finally {
      frame.remove();
    }
  });
});
