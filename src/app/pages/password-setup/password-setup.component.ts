import { DOCUMENT, Location } from '@angular/common';
import { Component, DestroyRef, OnInit, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { Auth } from '@angular/fire/auth';
import {
  confirmPasswordReset, sendPasswordResetEmail,
  signOut, verifyPasswordResetCode
} from 'firebase/auth';
import { LanguageService } from '../../services/language.service';
import { passwordChecks, readPasswordAction } from './password-action';

type State = 'checking' | 'password' | 'complete' | 'invalid' | 'unavailable' | 'request' | 'requested';

function authErrorCode(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

function codeIsInvalid(error: unknown) {
  return ['auth/expired-action-code', 'auth/invalid-action-code', 'auth/user-disabled',
    'auth/user-not-found', 'auth/invalid-credential'].includes(String(authErrorCode(error)));
}

@Component({
  selector: 'app-password-setup',
  imports: [FormsModule, RouterLink],
  templateUrl: './password-setup.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['../login/login.component.scss', './password-setup.component.scss']
})
export class PasswordSetupComponent implements OnInit {
  private readonly auth = inject(Auth);
  private readonly route = inject(ActivatedRoute);
  private readonly location = inject(Location);
  private readonly router = inject(Router);
  private readonly document = inject(DOCUMENT);
  readonly languageService = inject(LanguageService);

  readonly state = signal<State>('checking');
  readonly busy = signal(false);
  readonly issue = signal<'passwordSaveFailed' | 'passwordPolicyRejected' | 'recoveryRequestFailed' | null>(null);
  readonly loginHandoffIssue = signal(false);
  readonly redirecting = signal(false);
  readonly loginHref = this.location.prepareExternalUrl('/login');
  email = '';
  password = '';
  confirm = '';
  visible = false;

  private action: ReturnType<typeof readPasswordAction> = null;
  private handoffTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly destroyRef = inject(DestroyRef);

  constructor() {
    this.destroyRef.onDestroy(() => clearTimeout(this.handoffTimer));
  }

  async ngOnInit(): Promise<void> {
    if (this.route.snapshot.data['requestPassword']) {
      this.state.set('request');
      return;
    }
    const url = this.document.defaultView?.location;
    const historyState = this.location.getState() as { passwordSetupComplete?: boolean } | null;
    if (!url?.search && !url?.hash && historyState?.passwordSetupComplete === true) {
      this.state.set('complete');
      return;
    }
    this.action = readPasswordAction(url?.search ?? '', url?.hash.slice(1) ?? '', this.auth.app.options.apiKey ?? '');
    this.location.replaceState('/password-setup', '', { ...historyState, passwordSetupComplete: false });
    if (this.action?.language === 'en' || this.action?.language === 'he') {
      this.languageService.setLanguage(this.action.language);
    }
    await this.checkLink();
  }

  async checkLink(): Promise<void> {
    if (!this.action) {
      this.state.set('invalid');
      return;
    }
    this.state.set('checking');
    try {
      this.email = await verifyPasswordResetCode(this.auth, this.action.code);
      this.state.set('password');
    } catch (error) {
      this.state.set(codeIsInvalid(error) ? 'invalid' : 'unavailable');
    }
  }

  get checks() {
    return passwordChecks(this.password);
  }

  get canSave() {
    const { length, lowercase, digit } = this.checks;
    return length && lowercase && digit && this.password === this.confirm;
  }

  async save(): Promise<void> {
    if (this.busy() || !this.action || this.state() !== 'password' || !this.canSave) return;
    this.busy.set(true);
    this.issue.set(null);
    try {
      await confirmPasswordReset(this.auth, this.action.code, this.password);
    } catch (error) {
      if (codeIsInvalid(error)) this.state.set('invalid');
      else this.issue.set(['auth/weak-password', 'auth/password-does-not-meet-requirements'].includes(String(authErrorCode(error)))
        ? 'passwordPolicyRejected' : 'passwordSaveFailed');
      return;
    } finally {
      this.busy.set(false);
    }

    if (this.destroyRef.destroyed) return;
    this.action = null;
    this.password = '';
    this.confirm = '';
    this.state.set('complete');
    const completion = { passwordSetupComplete: true };
    this.rememberCompletedSetup(completion);
    this.redirecting.set(true);
    this.handoffTimer = setTimeout(() => {
      this.handoffTimer = undefined;
      void this.completeLoginHandoff(completion);
    }, 3000);
  }

  private async completeLoginHandoff(completion: { passwordSetupComplete: boolean }): Promise<void> {
    try {
      if (await this.signOutForLogin() && !this.destroyRef.destroyed) {
        const navigated = await this.router.navigateByUrl('/login', { replaceUrl: true, state: completion }).catch(() => false);
        if (!navigated && !this.destroyRef.destroyed) {
          // The router can restore its previous history state after a failed navigation.
          this.rememberCompletedSetup(completion);
        }
      }
    } finally {
      this.redirecting.set(false);
    }
  }

  private rememberCompletedSetup(completion: { passwordSetupComplete: boolean }): void {
    try {
      // Keep the confirmation on this history entry without retaining the code.
      this.location.replaceState('/password-setup', '', { ...(this.location.getState() as object), ...completion });
    } catch {
      // The success state and login link still work if history is unavailable.
    }
  }

  private async signOutForLogin(): Promise<boolean> {
    this.loginHandoffIssue.set(false);
    try {
      await signOut(this.auth);
      return true;
    } catch {
      this.loginHandoffIssue.set(true);
      return false;
    }
  }

  async followLoginLink(event: MouseEvent): Promise<void> {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    clearTimeout(this.handoffTimer);
    this.handoffTimer = undefined;
    this.redirecting.set(false);
    // Use normal browser navigation unless an active session needs signing out.
    if (!this.auth.currentUser) return;
    event.preventDefault();
    if (await this.signOutForLogin()) {
      this.document.defaultView?.location.assign(this.loginHref);
    }
  }

  async sendRecovery(): Promise<void> {
    const email = this.email.trim();
    if (this.busy() || this.state() !== 'request' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;
    this.busy.set(true);
    this.issue.set(null);
    try {
      this.auth.languageCode = this.languageService.language();
      await sendPasswordResetEmail(this.auth, email, {
        url: new URL(this.loginHref, this.document.location.origin).href,
        handleCodeInApp: false
      });
      this.state.set('requested');
    } catch (error) {
      if (authErrorCode(error) === 'auth/user-not-found') this.state.set('requested');
      else this.issue.set('recoveryRequestFailed');
    } finally {
      this.busy.set(false);
    }
  }
}
