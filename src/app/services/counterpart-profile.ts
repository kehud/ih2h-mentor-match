import { Firestore } from '@angular/fire/firestore';
import { Timestamp, doc, onSnapshot } from 'firebase/firestore';
import { Observable, combineLatest, map, of } from 'rxjs';
import { sharedProfileFields } from '../models/shared-mentee-profile.model';

interface CounterpartAssignment {
  menteeUid: string;
  mentorUid?: string;
  matchId?: string;
  assignedAt?: unknown;
  accessState?: 'approved' | 'revoked';
}

import { matchDetails } from '../models/match.model';

export function watchCounterpartProfile(
  firestore: Firestore, role: 'mentor' | 'mentee', mentorKey: string, assignment: CounterpartAssignment
) {
  const subjectUid = role === 'mentor' ? assignment.mentorUid : assignment.menteeUid;
  if (!subjectUid || assignment.accessState !== 'approved') return of(null);
  function watch(...path: string[]) {
    return new Observable<Record<string, unknown> | undefined>(subscriber =>
      onSnapshot(doc(firestore, path[0], ...path.slice(1)), { includeMetadataChanges: true },
        snapshot => subscriber.next(snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites
          ? undefined : snapshot.data()),
        () => { subscriber.next(undefined); subscriber.complete(); }));
  }
  const details$ = role === 'mentee' && assignment.matchId
    ? watch('matches', assignment.matchId, 'mentorView', 'details') : of(undefined);
  // A historical contact approval can be scoped to just this recipient.
  const recipient = role === 'mentor' ? assignment.menteeUid : assignment.mentorUid;
  const contact$ = recipient && assignment.matchId
    ? watch('mentorAssignments', mentorKey, 'disclosures', recipient) : of(undefined);
  return combineLatest([watch(role + 'Profiles', subjectUid), details$, contact$]).pipe(map(([profile, details, disclosure]) => {
    if (!profile || profile['uid'] !== subjectUid) return null;
    const fields = sharedProfileFields(profile);
    const pair = matchDetails(details);
    if (disclosure?.['matchId'] === assignment.matchId && disclosure?.['assignedAt'] instanceof Timestamp
        && assignment.assignedAt instanceof Timestamp && disclosure['assignedAt'].isEqual(assignment.assignedAt)
        && disclosure['approvedAt'] instanceof Timestamp) {
      const contact = sharedProfileFields(disclosure);
      fields.email ??= contact.email;
      fields.phone ??= contact.phone;
    }
    fields.displayName ||= ['firstName', 'lastName'].map(key => profile[key])
      .filter((name): name is string => typeof name === 'string').join(' ').trim();
    return {
      ...fields,
      matchReasonsEn: pair.reasons.en.join('\n'), matchReasonsHe: pair.reasons.he.join('\n'),
      sharedInterestsEn: pair.matchedAreas.en.join('\n'), sharedInterestsHe: pair.matchedAreas.he.join('\n'),
      cohort: typeof profile['cohort'] === 'string' ? profile['cohort'] : undefined,
      languages: Array.isArray(profile['languages'])
        ? profile['languages'].filter((item): item is string => typeof item === 'string') : undefined
    };
  }));
}
