import { Injectable, inject } from '@angular/core';
import { Auth, authState } from '@angular/fire/auth';
import {
  Firestore,
  doc,
  docData
} from '@angular/fire/firestore';
import { Observable, catchError, map, of, switchMap } from 'rxjs';

import { Mentee } from '../models/mentee.model';

export interface MenteeSession {
  signedIn: boolean;
  mentee: Mentee | null;
}

@Injectable({
  providedIn: 'root'
})
export class MenteeService {
  private readonly auth = inject(Auth);
  private readonly firestore = inject(Firestore);

  getMenteeSession(): Observable<MenteeSession> {
    return authState(this.auth).pipe(
      switchMap(user => {
        if (!user) {
          return of({ signedIn: false, mentee: null });
        }

        const menteeRef = doc(
          this.firestore,
          `mentees/${user.uid}`
        );

        return (docData(menteeRef) as Observable<Mentee | undefined>).pipe(
          map(mentee => ({ signedIn: true, mentee: mentee ?? null })),
          catchError(() => of({ signedIn: true, mentee: null }))
        );
      })
    );
  }
}
