import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { User } from '@angular/fire/auth';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';

import { routes } from '../app.routes';
import { AuthService } from '../services/auth.service';

@Component({ template: '' })
class RouteView {}

describe('Authenticated route entry', () => {
  let auth: jasmine.SpyObj<AuthService>;
  let router: Router;
  let signedInUser: User | null;

  beforeEach(() => {
    signedInUser = null;
    auth = jasmine.createSpyObj<AuthService>('AuthService', ['getRestoredUser', 'getRole']);
    auth.getRestoredUser.and.callFake(async () => signedInUser);
    Object.defineProperty(auth, 'uid', { get: () => signedInUser?.uid ?? null });
    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes.map(({ loadComponent, ...route }) =>
          loadComponent ? { ...route, component: RouteView } : route
        )),
        { provide: AuthService, useValue: auth }
      ]
    });
    router = TestBed.inject(Router);
  });

  it('waits for auth initialization and redirects a signed-out deep link to /login', async () => {
    let reportGuardStarted!: () => void;
    let finishRestoring!: (user: User | null) => void;
    const guardStarted = new Promise<void>(resolve => { reportGuardStarted = resolve; });
    auth.getRestoredUser.and.callFake(() => {
      reportGuardStarted();
      return new Promise(resolve => { finishRestoring = resolve; });
    });
    const harness = await RouterTestingHarness.create();
    const navigation = harness.navigateByUrl('/matches');
    await guardStarted;
    expect(harness.routeNativeElement).toBeNull();
    auth.getRestoredUser.and.resolveTo(null);
    finishRestoring(null);
    await navigation;
    expect(router.url).toBe('/login');
    expect(auth.getRole).not.toHaveBeenCalled();
  });

  it('routes a restored administrator from the login page and /matches to /admin', async () => {
    signedInUser = { uid: 'admin' } as User;
    auth.getRole.and.resolveTo('admin');
    const harness = await RouterTestingHarness.create('/login');
    expect(router.url).toBe('/admin');

    await harness.navigateByUrl('/matches');
    expect(router.url).toBe('/admin');
    expect(auth.getRole).toHaveBeenCalledWith('admin');
  });

  it('preserves a restored mentee session on /matches and denies entry to /admin', async () => {
    signedInUser = { uid: 'mentee' } as User;
    auth.getRole.and.resolveTo('mentee');
    const harness = await RouterTestingHarness.create('/matches');
    expect(router.url).toBe('/matches');

    await harness.navigateByUrl('/admin');
    expect(router.url).toBe('/matches');
  });

  it('routes restored mentors to My Mentee from login and other role routes', async () => {
    signedInUser = { uid: 'mentor' } as User;
    auth.getRole.and.resolveTo('mentor');
    const harness = await RouterTestingHarness.create('/login');
    for (const path of ['/login', '/matches', '/admin', '/my-mentee']) {
      await harness.navigateByUrl(path);
      expect(router.url).toBe('/my-mentee');
    }
  });

  it('redirects non-mentors away from My Mentee', async () => {
    signedInUser = { uid: 'mentee' } as User;
    auth.getRole.and.resolveTo('mentee');
    await RouterTestingHarness.create('/my-mentee');
    expect(router.url).toBe('/matches');
  });

  it('does not activate the administrator route if the role is unknown', async () => {
    signedInUser = { uid: 'unknown-role' } as User;
    auth.getRole.and.resolveTo(null);
    await RouterTestingHarness.create('/admin');
    expect(router.url).toBe('/matches');
  });
});
