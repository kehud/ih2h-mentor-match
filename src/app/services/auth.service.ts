import { Injectable, inject } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import {
  User,
  signInWithEmailAndPassword,
  signOut
} from 'firebase/auth';
import { Firestore } from '@angular/fire/firestore';
import { doc, getDoc } from 'firebase/firestore';

import type { AppRole } from '../models/app-user.model';

@Injectable({
  providedIn: 'root'
})
export class AuthService {
  private readonly auth = inject(Auth);
  private readonly firestore = inject(Firestore);
  private resolvedRole: { uid: string; role: AppRole | null } | null = null;
  private knownRole: { uid: string; role: AppRole } | null = null;

  async getRestoredUser(): Promise<User | null> {
    await this.auth.authStateReady();
    return this.auth.currentUser;
  }

  async login(email: string, password: string): Promise<User> {
    const credential = await signInWithEmailAndPassword(
      this.auth,
      email,
      password
    );

    return credential.user;
  }

  async logout(): Promise<void> {
    await signOut(this.auth);
    this.knownRole = null;
    this.resolvedRole = null;
  }

  rememberRole(uid: string, role: AppRole): void {
    this.knownRole = { uid, role };
  }

  async getRole(uid: string): Promise<AppRole | null> {
    if (this.knownRole?.uid === uid) {
      this.resolvedRole = this.knownRole;
      return this.knownRole.role;
    }

    let role: AppRole | null = null;
    try {
      const profile = await getDoc(doc(this.firestore, 'users', uid));
      const storedRole = profile.get('role');
      if (storedRole === 'admin' || storedRole === 'mentee' || storedRole === 'mentor') {
        role = storedRole;
      }
    } catch {
      // A failed role lookup leaves the role unknown.
    }
    if (this.uid === uid) this.resolvedRole = { uid, role };
    return role;
  }

  get currentRole(): AppRole | null {
    return this.resolvedRole?.uid === this.uid ? this.resolvedRole?.role ?? null : null;
  }

  get currentUser(): User | null {
    return this.auth.currentUser;
  }

  get uid(): string | null {
    return this.auth.currentUser?.uid ?? null;
  }

  get isLoggedIn(): boolean {
    return !!this.auth.currentUser;
  }
}
