import { DOCUMENT, Location } from '@angular/common';
import { Component, OnInit, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import {
  Auth, confirmPasswordReset, sendPasswordResetEmail,
  signOut, verifyPasswordResetCode
} from '@angular/fire/auth';
import { LanguageService } from '../../services/language.service';
import { passwordChecks, readPasswordAction } from './password-action';

type State = 'checking' | 'password' | 'invalid' | 'unavailable' | 'request' | 'requested';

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
  email = '';
  password = '';
  confirm = '';
  visible = false;

  private action: ReturnType<typeof readPasswordAction> = null;
  private completed = false;

  async ngOnInit(): Promise<void> {
    if (this.route.snapshot.data['requestPassword']) {
      this.state.set('request');
      return;
    }
    const url = this.document.defaultView?.location;
    this.action = readPasswordAction(url?.search ?? '', url?.hash.slice(1) ?? '', this.auth.app.options.apiKey ?? '');
    this.location.replaceState('/password-setup');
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
    const state = this.state();
    if (this.busy() || !this.action) return;
    if (state !== 'password' || !this.canContinue) return;
    this.busy.set(true);
    this.issue.set(null);
    try {
      if (!this.completed) {
        await confirmPasswordReset(this.auth, this.action.code, this.password);
        this.completed = true;
        this.password = '';
        this.confirm = '';
      }
      await signOut(this.auth);
      await this.router.navigateByUrl('/login', {
        replaceUrl: true, state: { passwordSetupComplete: true }
      });
    } catch (error) {
      if (codeIsInvalid(error)) this.state.set('invalid');
      else this.issue.set(['auth/weak-password', 'auth/password-does-not-meet-requirements'].includes(String(authErrorCode(error)))
        ? 'passwordPolicyRejected' : 'passwordSaveFailed');
    } finally {
      this.busy.set(false);
    }
  }

  get canContinue() {
    return this.completed || this.canSave;
  }

  async sendRecovery(): Promise<void> {
    const email = this.email.trim();
    if (this.busy() || this.state() !== 'request' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return;
    this.busy.set(true);
    this.issue.set(null);
    try {
      this.auth.languageCode = this.languageService.language();
      await sendPasswordResetEmail(this.auth, email);
      this.state.set('requested');
    } catch (error) {
      if (authErrorCode(error) === 'auth/user-not-found') this.state.set('requested');
      else this.issue.set('recoveryRequestFailed');
    } finally {
      this.busy.set(false);
    }
  }
}
