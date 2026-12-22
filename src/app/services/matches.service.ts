import { Injectable, inject } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import { Firestore } from '@angular/fire/firestore';
import { Observable, distinctUntilChanged, from, switchMap } from 'rxjs';

import { FirebaseError } from 'firebase/app';
import { onAuthStateChanged } from 'firebase/auth';
import {
  collection,
  doc,
  getDocFromServer,
  getDocsFromServer,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  Transaction,
  where
} from 'firebase/firestore';

import { Match, matchBelongsTo, matchDetails } from '../models/match.model';
import type { MentorAssignment } from '../models/admin.model';

type AssignmentAvailability = Pick<MentorAssignment, 'menteeUid' | 'mentorUid'>;

const unavailableAssignment: AssignmentAvailability = {
  menteeUid: '__unavailable__'
};

export class MentorUnavailableError extends Error {
  constructor() {
    super('This mentor is no longer available.');
    this.name = 'MentorUnavailableError';
  }
}

export class MenteeAlreadySelectedError extends Error {
  constructor() {
    super('A final mentor selection has already been saved.');
    this.name = 'MenteeAlreadySelectedError';
  }
}

export class FeedbackActionLimitError extends Error {
  constructor() {
    super('The feedback action limit has been reached.');
    this.name = 'FeedbackActionLimitError';
  }
}

@Injectable({
  providedIn: 'root'
})
export class MatchesService {
  private readonly auth = inject(Auth);
  private readonly db = inject(Firestore);

  getMyMatches(): Observable<Match[]> {
    return new Observable<Match[]>(subscriber => {
      const { auth, db } = this;

      let unsubscribeMatches: (() => void) | null = null;
      const unsubscribeAssignments = new Map<string, () => void>();

      const unsubscribeAuth = onAuthStateChanged(auth, user => {
        unsubscribeMatches?.();
        unsubscribeMatches = null;
        unsubscribeAssignments.forEach(unsubscribe => unsubscribe());
        unsubscribeAssignments.clear();

        if (!user) {
          subscriber.next([]);
          return;
        }

        const matchesQuery = query(
          collection(db, 'matches'),
          where('menteeUid', '==', user.uid)
        );

        const mentorAssignments = new Map<string, AssignmentAvailability | null>();
        let currentMatches: Match[] = [];

        const publishAvailableMatches = () => {
          // Wait for availability before publishing the ranked matches.
          if (currentMatches.some(match => !mentorAssignments.has(match.mentorKey))) {
            return;
          }

          subscriber.next(
            currentMatches.filter(match => {
              const assignment = mentorAssignments.get(match.mentorKey);

              return !assignment || (assignment.menteeUid === user.uid
                && (!assignment.mentorUid || !match.mentorUid || assignment.mentorUid === match.mentorUid));
            })
          );
        };

        const reconcileAssignmentListeners = () => {
          const mentorKeys = new Set(currentMatches.map(match => match.mentorKey));

          unsubscribeAssignments.forEach((unsubscribe, mentorKey) => {
            if (!mentorKeys.has(mentorKey)) {
              unsubscribe();
              unsubscribeAssignments.delete(mentorKey);
              mentorAssignments.delete(mentorKey);
            }
          });

          mentorKeys.forEach(mentorKey => {
            if (unsubscribeAssignments.has(mentorKey)) {
              return;
            }

            const unsubscribe = onSnapshot(
              doc(db, 'mentorAssignments', mentorKey),
              assignmentSnapshot => {
                mentorAssignments.set(
                  mentorKey,
                  assignmentSnapshot.exists() ? assignmentSnapshot.data() as AssignmentAvailability : null
                );
                publishAvailableMatches();
              },
              () => {
                // A mentor assigned to somebody else is intentionally not readable
                // by mentees. Treat that denied lookup as unavailable in the UI.
                mentorAssignments.set(mentorKey, unavailableAssignment);
                publishAvailableMatches();
              }
            );

            unsubscribeAssignments.set(mentorKey, unsubscribe);
          });
        };

        unsubscribeMatches = onSnapshot(
          matchesQuery,
          snapshot => {
            currentMatches = snapshot.docs
              .map(document => ({
                ...document.data(),
                id: document.id
              } as Match))
              .filter(match => matchBelongsTo(match, user.uid))
              .sort((a, b) => a.rank - b.rank);

            reconcileAssignmentListeners();
            publishAvailableMatches();
          },
          error => subscriber.error(error)
        );
      });

      return () => {
        unsubscribeMatches?.();
        unsubscribeAssignments.forEach(unsubscribe => unsubscribe());
        unsubscribeAssignments.clear();
        unsubscribeAuth();
      };
    }).pipe(
      distinctUntilChanged((previous, current) => previous.length === current.length
        && previous.every((match, index) => match === current[index])),
      switchMap(matches => from(Promise.all(matches
        .filter((match, index) => index < 3 || match.decision === 'selected')
        .map(async match => {
          if (!match.id) return match;
          const snapshot = await getDocFromServer(doc(this.db, 'matches', match.id, 'menteeView', 'details'));
          return snapshot.exists() ? { ...match, ...matchDetails(snapshot.data()) } : match;
        }))))
    );
  }

  async selectMentor(match: Match): Promise<void> {
    if (!match.id) {
      throw new Error('Match ID is required.');
    }

    const matchId = match.id;
    const { auth, db } = this;
    const user = auth.currentUser;

    if (!user) {
      throw new Error('User is not authenticated.');
    }

    const mentorKey = match.mentorKey;
    const matchRef = doc(db, 'matches', matchId);
    const assignmentRef = doc(db, 'mentorAssignments', mentorKey);
    const userRef = doc(db, 'users', user.uid);

    try {
      const existing = await getDocsFromServer(query(collection(db, 'mentorAssignments'),
        where('menteeUid', '==', user.uid), limit(2)));
      if (existing.size === 1 && existing.docs[0].id === mentorKey
        && (existing.docs[0].get('matchId') ?? matchId) === matchId) return;
      if (!existing.empty) throw new MenteeAlreadySelectedError();

      await runTransaction(db, async transaction => {
        const [matchSnapshot, assignmentSnapshot, userSnapshot] = await Promise.all([
          transaction.get(matchRef),
          transaction.get(assignmentRef),
          transaction.get(userRef)
        ]);

        if (userSnapshot.get('selection') !== undefined) throw new MenteeAlreadySelectedError();

        this.assertSelectionCanBeSaved(
          transaction,
          matchSnapshot.data() as Partial<Match> | undefined,
          assignmentSnapshot.exists(),
          userSnapshot.get('firstSelectionAt'),
          user.uid,
          mentorKey,
          matchId,
          matchRef,
          assignmentRef,
          userRef
        );
      });
    } catch (error) {
      const profile = await getDocFromServer(userRef).catch(() => null);
      if (!profile?.exists() || auth.currentUser?.uid !== user.uid) {
        throw error;
      }

      const selection = profile.get('selection');
      if (selection !== undefined) {
        if (selection?.matchId === matchId && selection?.mentorKey === mentorKey) {
          const saved = await getDocFromServer(assignmentRef).catch(() => null);
          if (saved?.get('menteeUid') === user.uid && (saved.get('matchId') ?? matchId) === matchId) return;
        }
        throw new MenteeAlreadySelectedError();
      }

      if (error instanceof FirebaseError && error.code === 'permission-denied') {
        // The rules deny a direct read of assignments owned by another mentee.
        const unavailable = await getDocFromServer(assignmentRef).then(
          snapshot => snapshot.exists() && snapshot.get('menteeUid') !== user.uid,
          readError => readError instanceof FirebaseError && readError.code === 'permission-denied'
        );
        if (unavailable) {
          throw new MentorUnavailableError();
        }
      }

      throw error;
    }
  }

  async toggleNotInterested(match: Match): Promise<void> {
    if (!match.id) {
      throw new Error('Match ID is required.');
    }

    const { auth, db } = this;
    const user = auth.currentUser;

    if (!user) {
      throw new Error('User is not authenticated.');
    }

    const matchRef = doc(db, 'matches', match.id);
    const userRef = doc(db, 'users', user.uid);

    await runTransaction(db, async transaction => {
      const [matchSnapshot, userSnapshot] = await Promise.all([
        transaction.get(matchRef),
        transaction.get(userRef)
      ]);
      const storedMatch = matchSnapshot.data() as Partial<Match> | undefined;
      if (!storedMatch || !matchBelongsTo(storedMatch as Match, user.uid) || !matchSnapshot.exists()) {
        throw new Error('Match does not belong to the authenticated mentee.');
      }

      if (userSnapshot.get('selection') !== undefined) {
        throw new MenteeAlreadySelectedError();
      }

      const feedbackActionCount: number = userSnapshot.get('feedbackActionCount') ?? 0;

      if (feedbackActionCount >= 5) {
        throw new FeedbackActionLimitError();
      }

      if (
        storedMatch.decision !== 'pending'
        && storedMatch.decision !== 'passed'
        && storedMatch.decision !== 'liked'
      ) {
        throw new Error('This match decision cannot be changed.');
      }

      transaction.update(matchRef, {
        decision: storedMatch.decision === 'passed' ? 'pending' : 'passed'
      });
      transaction.update(userRef, { feedbackActionCount: feedbackActionCount + 1 });
    });
  }

  private assertSelectionCanBeSaved(
    transaction: Transaction,
    match: Partial<Match> | undefined,
    assignmentExists: boolean,
    firstSelectionAt: unknown,
    menteeUid: string,
    mentorKey: string,
    matchId: string,
    matchRef: ReturnType<typeof doc>,
    assignmentRef: ReturnType<typeof doc>,
    userRef: ReturnType<typeof doc>
  ): void {
    if (!match || !matchBelongsTo(match as Match, menteeUid) || !match.mentorKey) {
      throw new Error('Match does not belong to the authenticated mentee.');
    }

    if (match.mentorKey !== mentorKey) {
      throw new Error('Match mentor has changed. Please refresh and try again.');
    }

    if (match.decision === 'selected') throw new MenteeAlreadySelectedError();

    if (assignmentExists) {
      throw new MentorUnavailableError();
    }

    const selectionTimestamp = serverTimestamp();

    transaction.set(assignmentRef, {
      menteeUid,
      assignedAt: selectionTimestamp,
      matchId,
      ...(match.mentorUid ? { mentorUid: match.mentorUid } : {})
    });

    transaction.update(userRef, {
      selection: { matchId, mentorKey },
      ...(firstSelectionAt === undefined ? { firstSelectionAt: selectionTimestamp } : {})
    });
    transaction.update(matchRef, { decision: 'selected' });
  }
}
