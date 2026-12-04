import { Injectable, inject } from '@angular/core';
import { Auth, authState } from '@angular/fire/auth';
import {
  Firestore, Timestamp, collection, doc, docData, getDocFromServer, onSnapshot, query, where
} from '@angular/fire/firestore';
import { Observable, catchError, combineLatest, distinctUntilChanged, from, map, of, shareReplay, startWith, switchMap } from 'rxjs';
import { mergeMenteeProfile, type Mentee, type RoleProfile } from '../models/mentee.model';
import { approvedMentorProfile, type SharedProfileFields } from '../models/shared-mentee-profile.model';
import type { MentorAssignment } from '../models/admin.model';
import { getRelationshipStatus, type RelationshipStatus } from '../models/relationship-status.model';

export interface MenteeSession {
  signedIn: boolean;
  mentee: Mentee | null;
  assignment: MentorAssignment | null;
  sharedMentor: SharedProfileFields | null;
  relationshipStatus: RelationshipStatus;
}

@Injectable({ providedIn: 'root' })
export class MenteeService {
  private readonly auth = inject(Auth);
  private readonly firestore = inject(Firestore);

  getMenteeSession(): Observable<MenteeSession> {
    return authState(this.auth).pipe(switchMap(user => {
      if (!user) return of({ signedIn: false, mentee: null, assignment: null, sharedMentor: null, relationshipStatus: 'selected' as const });

      const profile$ = (docData(doc(this.firestore, 'mentees', user.uid)) as Observable<Mentee | undefined>).pipe(
        catchError(() => of(undefined)),
        shareReplay({ bufferSize: 1, refCount: true })
      );
      const canonical$ = from(getDocFromServer(doc(this.firestore, 'menteeProfiles', user.uid))).pipe(
        map(snapshot => snapshot.data() as RoleProfile | undefined),
        catchError(() => of(undefined)),
        startWith(undefined)
      );
      const ownedAssignments = query(collection(this.firestore, 'mentorAssignments'), where('menteeUid', '==', user.uid));
      const assignment$ = new Observable<MentorAssignment | null>(subscriber =>
        onSnapshot(ownedAssignments, snapshot => {
          const record = snapshot.docs[0];
          const assignment = snapshot.size === 1 ? { ...record.data(), id: record.id } as MentorAssignment : null;
          subscriber.next(assignment);
        }, error => subscriber.error(error))
      ).pipe(
        // A legacy rules release permits only the exact document lookup.
        catchError(() => profile$.pipe(
          map(mentee => mentee?.selectedMentorKey),
          distinctUntilChanged(),
          switchMap(key => key
            ? docData(doc(this.firestore, 'mentorAssignments', key)).pipe(
              map(data => data?.['menteeUid'] === user.uid ? { ...data, id: key } as MentorAssignment : null),
              catchError(() => of(null)))
            : of(null))
        )),
        shareReplay({ bufferSize: 1, refCount: true })
      );
      const approved$ = assignment$.pipe(
        map(assignment => assignment?.mentorUid ? assignment.id : null),
        distinctUntilChanged(),
        switchMap(mentorKey => mentorKey
          ? new Observable<{ mentorKey: string; data: unknown } | null>(subscriber => {
            subscriber.next(null);
            return onSnapshot(doc(this.firestore, 'menteeSharedMentorProfiles', mentorKey),
              { includeMetadataChanges: true },
              snapshot => subscriber.next(snapshot.metadata.fromCache ? null : { mentorKey, data: snapshot.data() }),
              () => subscriber.next(null));
          })
          : of(null))
      );

      return combineLatest([profile$, canonical$, assignment$, approved$]).pipe(
        map(([legacy, canonical, assignment, approved]): MenteeSession => {
          const connected = assignment?.assignedAt instanceof Timestamp
            && assignment.portalAssignmentAt instanceof Timestamp
            && assignment.portalAssignmentAt.isEqual(assignment.assignedAt)
            && assignment.portalMenteeUid === user.uid
            && assignment.firstPortalAccessAt instanceof Timestamp;
          return {
            signedIn: true,
            mentee: legacy ? mergeMenteeProfile({ ...legacy, email: user.email ?? legacy.email }, canonical)
              : canonical ? mergeMenteeProfile({ email: user.email ?? '', firstName: '', lastName: '', status: 'active' }, canonical)
                : null,
            assignment,
            sharedMentor: assignment && approved?.mentorKey === assignment.id
              ? approvedMentorProfile(assignment, approved.data) : null,
            relationshipStatus: getRelationshipStatus(assignment ?? undefined, connected)
          };
        })
      );
    }));
  }
}
