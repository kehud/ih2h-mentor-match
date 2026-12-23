import { Injectable, inject } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { Firestore } from '@angular/fire/firestore';
import { Timestamp, collection, doc, getDocFromServer, onSnapshot, query, where } from 'firebase/firestore';
import { Observable, catchError, combineLatest, distinctUntilChanged, from, map, of, shareReplay, startWith, switchMap } from 'rxjs';
import { canonicalMentee, type Mentee, type MenteeAccount, type RoleProfile } from '../models/mentee.model';
import { type SharedProfileFields } from '../models/shared-mentee-profile.model';
import type { MentorAssignment } from '../models/admin.model';
import { watchCounterpartProfile } from './counterpart-profile';
import { getRelationshipStatus, type RelationshipStatus } from '../models/relationship-status.model';

type AssignmentState = 'unknown' | 'unselected' | 'assigned';

interface AssignmentResult {
  assignment: MentorAssignment | null;
  assignmentState: AssignmentState;
}

const unknownAssignment: AssignmentResult = { assignment: null, assignmentState: 'unknown' };

export interface MenteeSession extends AssignmentResult {
  signedIn: boolean;
  mentee: Mentee | null;
  sharedMentor: SharedProfileFields | null;
  relationshipStatus: RelationshipStatus;
}

@Injectable({ providedIn: 'root' })
export class MenteeService {
  private readonly auth = inject(Auth);
  private readonly firestore = inject(Firestore);

  getMenteeSession(): Observable<MenteeSession> {
    const users = new Observable<User | null>(subscriber => onAuthStateChanged(this.auth, subscriber));
    return users.pipe(switchMap(user => {
      if (!user) return of({ signedIn: false, mentee: null, ...unknownAssignment, sharedMentor: null, relationshipStatus: 'selected' as const });

      const account$ = new Observable<MenteeAccount | undefined>(subscriber =>
        onSnapshot(doc(this.firestore, 'users', user.uid),
          snapshot => subscriber.next(snapshot.data() as MenteeAccount | undefined),
          error => subscriber.error(error))
      ).pipe(
        catchError(() => of(undefined)),
        shareReplay({ bufferSize: 1, refCount: true })
      );
      const canonical$ = from(getDocFromServer(doc(this.firestore, 'menteeProfiles', user.uid))).pipe(
        map(snapshot => snapshot.data() as RoleProfile | undefined),
        catchError(() => of(undefined)),
        startWith(undefined)
      );
      const ownedAssignments = query(collection(this.firestore, 'mentorAssignments'), where('menteeUid', '==', user.uid));
      const assignment$ = new Observable<AssignmentResult>(subscriber =>
        onSnapshot(ownedAssignments, { includeMetadataChanges: true }, snapshot => {
          const record = snapshot.docs[0];
          const assignment = snapshot.size === 1 ? { ...record.data(), id: record.id } as MentorAssignment : null;
          const { fromCache, hasPendingWrites } = snapshot.metadata;
          const verified = !fromCache && !hasPendingWrites && snapshot.size <= 1;
          subscriber.next({
            assignment,
            assignmentState: verified ? (assignment ? 'assigned' : 'unselected') : 'unknown'
          });
        }, error => subscriber.error(error))
      ).pipe(
        // A legacy rules release permits only the exact document lookup.
        catchError(() => account$.pipe(
          map(account => account?.selection?.mentorKey),
          distinctUntilChanged(),
          switchMap(key => key
            ? new Observable<AssignmentResult>(subscriber => onSnapshot(
              doc(this.firestore, 'mentorAssignments', key), { includeMetadataChanges: true }, snapshot => {
                const data = snapshot.data();
                const assignment = data?.['menteeUid'] === user.uid ? { ...data, id: key } as MentorAssignment : null;
                const { fromCache, hasPendingWrites } = snapshot.metadata;
                subscriber.next({
                  assignment,
                  assignmentState: assignment && !fromCache && !hasPendingWrites ? 'assigned' : 'unknown'
                });
              }, () => subscriber.next(unknownAssignment)))
            : of(unknownAssignment))
        )),
        shareReplay({ bufferSize: 1, refCount: true })
      );
      const approved$ = assignment$.pipe(
        map(({ assignment, assignmentState }) => assignmentState === 'assigned' ? assignment : null),
        distinctUntilChanged((a, b) => a?.id === b?.id && a?.mentorUid === b?.mentorUid && a?.matchId === b?.matchId && a?.accessState === b?.accessState
          && (a?.assignedAt instanceof Timestamp && b?.assignedAt instanceof Timestamp
            ? a.assignedAt.isEqual(b.assignedAt) : a?.assignedAt === b?.assignedAt)),
        switchMap(assignment => assignment?.mentorUid && assignment.accessState === 'approved'
          ? watchCounterpartProfile(this.firestore, 'mentor', assignment.id, assignment).pipe(
            map(profile => ({ assignment, profile })), startWith(null))
          : of(null))
      );

      return combineLatest([account$, canonical$, assignment$, approved$]).pipe(
        map(([account, canonical, { assignment, assignmentState }, approved]): MenteeSession => {
          const connected = assignment?.assignedAt instanceof Timestamp
            && assignment.portalAssignmentAt instanceof Timestamp
            && assignment.portalAssignmentAt.isEqual(assignment.assignedAt)
            && assignment.portalMenteeUid === user.uid
            && assignment.firstPortalAccessAt instanceof Timestamp;
          return {
            signedIn: true,
            mentee: account ? canonicalMentee({ ...account, email: user.email ?? account.email }, canonical) : null,
            assignment,
            assignmentState,
            sharedMentor: assignmentState === 'assigned' && assignment?.accessState === 'approved' && approved?.assignment.id === assignment.id
              && approved.assignment.mentorUid === assignment.mentorUid && approved.assignment.matchId === assignment.matchId && approved.assignment.accessState === assignment.accessState
              && assignment.assignedAt instanceof Timestamp && approved.assignment.assignedAt instanceof Timestamp
              && approved.assignment.assignedAt.isEqual(assignment.assignedAt) ? approved.profile : null,
            relationshipStatus: getRelationshipStatus(assignment ?? undefined, connected)
          };
        })
      );
    }));
  }
}
