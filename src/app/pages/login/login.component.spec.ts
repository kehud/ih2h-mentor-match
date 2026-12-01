import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { Firestore } from '@angular/fire/firestore';
import { AuthService } from '../../services/auth.service';
import { LoginComponent } from './login.component';

describe('LoginComponent password-setup feedback', () => {
  const login = jasmine.createSpy('login');

  beforeEach(() => {
    login.calls.reset();
    TestBed.configureTestingModule({
      imports: [LoginComponent],
      providers: [provideRouter([]), { provide: Firestore, useValue: {} },
        { provide: AuthService, useValue: { login } }]
    });
    spyOn(TestBed.inject(Router), 'getCurrentNavigation').and.returnValue({
      extras: { state: { passwordSetupComplete: true } }
    } as unknown as ReturnType<Router['getCurrentNavigation']>);
  });

  it('clears success before authentication finishes and shows only the login error', async () => {
    let rejectLogin!: (error: unknown) => void;
    login.and.returnValue(new Promise((_, reject) => { rejectLogin = reject; }));
    const fixture = TestBed.createComponent(LoginComponent);
    const component = fixture.componentInstance;
    component.email = 'mentee@example.test';
    component.password = 'Test-password8';
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.auth-status')).not.toBeNull();

    const attempt = component.login();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.auth-status')).toBeNull();
    rejectLogin({ code: 'auth/invalid-credential' });
    await attempt;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.error')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.auth-status')).toBeNull();
  });

  it('also clears success before displaying a missing-fields error', async () => {
    const fixture = TestBed.createComponent(LoginComponent);
    await fixture.componentInstance.login();
    fixture.detectChanges();
    expect(login).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('.error')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.auth-status')).toBeNull();
  });
});
