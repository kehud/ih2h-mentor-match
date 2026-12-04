import { Injectable, inject } from '@angular/core';
import { Auth, authState } from '@angular/fire/auth';
import {
  Firestore,
  Timestamp,
  doc,
  docData
} from '@angular/fire/firestore';
import { Observable, catchError, combineLatest, distinctUntilChanged, map, of, shareReplay, startWith, switchMap } from 'rxjs';

import { Mentee } from '../models/mentee.model';
import type { MentorAssignment } from '../models/admin.model';
import { getRelationshipStatus, type RelationshipStatus } from '../models/relationship-status.model';


export interface MenteeSession {
  signedIn: boolean;
  mentee: Mentee | null;
  relationshipStatus: RelationshipStatus;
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
          return of({ signedIn: false, mentee: null, relationshipStatus: 'selected' as const });
        }

        const menteeRef = doc(
          this.firestore,
          `mentees/${user.uid}`
        );

        const profile$ = (docData(menteeRef) as Observable<Mentee | undefined>).pipe(
          catchError(() => of(undefined)),
          shareReplay({ bufferSize: 1, refCount: true })
        );
        const lifecycle$ = profile$.pipe(
          map(mentee => mentee?.selectedMentorKey),
          distinctUntilChanged(),
          switchMap(mentorKey => {
            const fallback = { mentorKey, status: 'selected' as const };
            if (!mentorKey) return of(fallback);

            const assignmentRef = doc(this.firestore, 'mentorAssignments', mentorKey);
            return (docData(assignmentRef) as Observable<MentorAssignment | undefined>).pipe(
              map(assignment => {
                if (assignment?.menteeUid !== user.uid) return fallback;
                const connected = assignment.assignedAt instanceof Timestamp
                  && assignment.portalAssignmentAt instanceof Timestamp
                  && assignment.portalAssignmentAt.isEqual(assignment.assignedAt)
                  && assignment.portalMenteeUid === user.uid
                  && assignment.firstPortalAccessAt instanceof Timestamp;
                return { mentorKey, status: getRelationshipStatus(assignment, connected) };
              }),
              startWith(fallback),
              catchError(() => of(fallback))
            );
          })
        );

        return combineLatest([profile$, lifecycle$]).pipe(
          map(([mentee, lifecycle]): MenteeSession => ({
            signedIn: true,
            mentee: mentee ?? null,
            relationshipStatus: mentee?.selectedMentorKey === lifecycle.mentorKey ? lifecycle.status : 'selected'
          }))
        );
      })
    );
  }
}
