import { Firestore, Timestamp, doc, onSnapshot } from '@angular/fire/firestore';
import { Observable, combineLatest, map, of } from 'rxjs';
import { sharedProfileFields } from '../models/shared-mentee-profile.model';

interface CounterpartAssignment {
  menteeUid: string;
  mentorUid?: string;
  assignedAt?: unknown;
  matchId?: string;
}

export function watchCounterpartProfile(
  firestore: Firestore, role: 'mentor' | 'mentee', mentorKey: string, assignment: CounterpartAssignment
) {
  const subjectUid = role === 'mentor' ? assignment.mentorUid : assignment.menteeUid;
  const recipientUid = role === 'mentor' ? assignment.menteeUid : assignment.mentorUid;
  function watch(...path: string[]) {
    return new Observable<Record<string, unknown> | undefined>(subscriber =>
      onSnapshot(doc(firestore, path[0], ...path.slice(1)), { includeMetadataChanges: true },
        snapshot => subscriber.next(snapshot.metadata.fromCache ? undefined : snapshot.data()),
        () => { subscriber.next(undefined); subscriber.complete(); }));
  }
  function sameInstance(value: unknown) {
    return value instanceof Timestamp && assignment.assignedAt instanceof Timestamp
      && value.isEqual(assignment.assignedAt);
  }
  const legacy$ = watch(role === 'mentor' ? 'menteeSharedMentorProfiles' : 'mentorSharedProfiles', mentorKey);
  const canonical$ = subjectUid ? watch(role + 'Profiles', subjectUid) : of(undefined);
  const disclosure$ = recipientUid && assignment.matchId
    ? watch('mentorAssignments', mentorKey, 'disclosures', recipientUid)
    : of(undefined);

  return combineLatest([legacy$, canonical$, disclosure$]).pipe(map(([legacy, canonical, disclosure]) => {
    const approvedLegacy = legacy && legacy['menteeUid'] === assignment.menteeUid
      && (legacy['mentorUid'] === assignment.mentorUid || (role === 'mentee' && legacy['mentorUid'] === undefined))
      && (role === 'mentee' || legacy['approvedAt'] instanceof Timestamp)
      && sameInstance(legacy['assignedAt']) ? legacy : undefined;
    const approvedCanonical = canonical?.['uid'] === subjectUid ? canonical : undefined;
    const approvedDisclosure = disclosure && sameInstance(disclosure['assignedAt'])
      && disclosure['matchId'] === assignment.matchId && disclosure['approvedAt'] instanceof Timestamp ? disclosure : undefined;
    if (!approvedCanonical && !approvedLegacy) return null;

    const fields = sharedProfileFields({ ...approvedLegacy, ...approvedCanonical });
    if (!fields.displayName && approvedCanonical) {
      fields.displayName = ['firstName', 'lastName'].map(key => approvedCanonical[key])
        .filter((name): name is string => typeof name === 'string').join(' ').trim();
    }
    const restricted = sharedProfileFields(approvedDisclosure ?? approvedLegacy);
    const approvedPairFields = sharedProfileFields(approvedLegacy);
    return {
      ...fields,
      email: restricted.email, phone: restricted.phone,
      matchReasons: restricted.matchReasons, matchReasonsEn: restricted.matchReasonsEn,
      matchReasonsHe: restricted.matchReasonsHe,
      sharedInterests: approvedPairFields.sharedInterests,
      sharedInterestsEn: approvedPairFields.sharedInterestsEn,
      sharedInterestsHe: approvedPairFields.sharedInterestsHe,
      cohort: typeof approvedCanonical?.['cohort'] === 'string' ? approvedCanonical['cohort'] : undefined,
      languages: Array.isArray(approvedCanonical?.['languages'])
        ? approvedCanonical['languages'].filter((item): item is string => typeof item === 'string') : undefined
    };
  }));
}
