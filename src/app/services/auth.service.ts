import { Injectable, inject } from '@angular/core';
import {
  Auth,
  User,
  signInWithEmailAndPassword,
  signOut
} from '@angular/fire/auth';
import { Firestore, doc, getDoc } from '@angular/fire/firestore';

import type { AppRole } from '../models/app-user.model';

@Injectable({
  providedIn: 'root'
})
export class AuthService {
  private readonly auth = inject(Auth);
  private readonly firestore = inject(Firestore);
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
  }

  rememberRole(uid: string, role: AppRole): void {
    this.knownRole = { uid, role };
  }

  async getRole(uid: string): Promise<AppRole | null> {
    if (this.knownRole?.uid === uid) {
      return this.knownRole.role;
    }

    try {
      const profile = await getDoc(doc(this.firestore, 'users', uid));
      const role = profile.get('role');
      return role === 'admin' || role === 'mentee' || role === 'mentor' ? role : null;
    } catch {
      return null;
    }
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
