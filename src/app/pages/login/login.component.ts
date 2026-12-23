import { Component, inject, ChangeDetectionStrategy } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Firestore } from '@angular/fire/firestore';
import { doc, getDocFromServer, runTransaction, serverTimestamp } from 'firebase/firestore';

import { FirebaseError } from 'firebase/app';

import { homeForRole } from '../../models/app-user.model';
import { AuthService } from '../../services/auth.service';
import { LanguageService } from '../../services/language.service';

@Component({
  selector: 'app-login',
  standalone: true,
  imports: [FormsModule, RouterLink],
  templateUrl: './login.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './login.component.scss'
})
export class LoginComponent {
  private readonly authService = inject(AuthService);
  private readonly firestore = inject(Firestore);
  private readonly router = inject(Router);
  readonly languageService = inject(LanguageService);

  passwordSetupComplete = this.router.getCurrentNavigation()?.extras.state?.['passwordSetupComplete'] === true;

  email = '';
  password = '';

  loading = false;
  errorMessage = '';
  private loadingStartedAt = 0;

  async login(): Promise<void> {
    this.passwordSetupComplete = false;
    if (!this.email || !this.password) {
      this.errorMessage = this.languageService.t('emailAndPasswordRequired');
      return;
    }

    this.loading = true;
    this.loadingStartedAt = Date.now();
    this.errorMessage = '';

    let signedIn = false;
    try {
      const user = await this.authService.login(
        this.email.trim(),
        this.password
      );

      signedIn = true;
      const role = await this.recordLogin(user.uid);
      await this.waitForBrandedTransition();
      await this.router.navigateByUrl(homeForRole(role));
    } catch (error: any) {
      if (signedIn) await this.authService.logout().catch(() => {});

      switch (error?.code) {
        case 'auth/invalid-credential':
          this.errorMessage = this.languageService.t('invalidEmailOrPassword');
          break;

        case 'auth/invalid-email':
          this.errorMessage = this.languageService.t('invalidEmailAddress');
          break;

        case 'auth/too-many-requests':
          this.errorMessage = this.languageService.t('tooManyAttempts');
          break;

        default:
          this.errorMessage = this.languageService.t('loginFailed');
      }
    } finally {
      this.password = '';
      this.loading = false;
    }
  }

  private async waitForBrandedTransition(): Promise<void> {
    const remainingDuration = Math.max(0, 2000 - (Date.now() - this.loadingStartedAt));

    if (remainingDuration) {
      await new Promise<void>(resolve => setTimeout(resolve, remainingDuration));
    }
  }

  private async recordLogin(uid: string): Promise<unknown> {
    const userRef = doc(this.firestore, `users/${uid}`);
    const role = await runTransaction(this.firestore, async transaction => {
      const snapshot = await transaction.get(userRef);
      const timestamp = serverTimestamp();
      transaction.update(userRef, {
        lastLoginAt: timestamp,
        ...('firstLoginAt' in (snapshot.data() ?? {}) ? {} : { firstLoginAt: timestamp })
      });
      return snapshot.get('role');
    }).catch(async (error: unknown) => {
      if (!(error instanceof FirebaseError) || error.code !== 'permission-denied') throw error;

      // Read-only maintenance blocks login timestamps but still authorizes a role lookup.
      const snapshot = await getDocFromServer(userRef);
      return snapshot.get('role');
    });

    if (role !== 'admin' && role !== 'mentee' && role !== 'mentor') {
      throw new Error('No recognized role for the signed-in account.');
    }
    this.authService.rememberRole(uid, role);
    return role;
  }
}
