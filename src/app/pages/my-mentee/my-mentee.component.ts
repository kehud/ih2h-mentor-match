import { Component, DestroyRef, computed, NgZone, OnInit, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { Auth } from '@angular/fire/auth';
import { onAuthStateChanged } from 'firebase/auth';
import { Firestore } from '@angular/fire/firestore';
import { Timestamp, doc, getDocFromServer, onSnapshot, runTransaction, serverTimestamp } from 'firebase/firestore';
import { Router } from '@angular/router';
import { AuthService } from '../../services/auth.service';
import { watchCounterpartProfile } from '../../services/counterpart-profile';
import { LanguageService } from '../../services/language.service';

import { SHARED_PROFILE_SECTIONS, SharedProfileFields, connectionTags, normalizeSharedEmail, normalizeSharedPhone, sharedSection } from '../../models/shared-mentee-profile.model';

import { PortalContactComponent } from '../../components/mentor-portal/portal-contact';
import { PortalLoadingOverlayComponent } from '../../components/mentor-portal/portal-loading-overlay';
import { PortalHeaderComponent } from '../../components/mentor-portal/portal-header';
import { PortalProfileComponent } from '../../components/mentor-portal/portal-profile';
import { SelectedProfileLayoutComponent } from '../../components/mentor-portal/selected-profile-layout';

interface AssignmentIdentity {
  menteeUid: string;
  assignedAt: Timestamp;
  mentorUid: string;
  matchId?: string;
}

function matchesAssignment(data: Record<string, unknown> | undefined, assignment: AssignmentIdentity): boolean {
  const assignedAt = data?.['assignedAt'];
  return data?.['menteeUid'] === assignment.menteeUid
    && (data?.['mentorUid'] === undefined || data['mentorUid'] === assignment.mentorUid)
    && assignedAt instanceof Timestamp && assignedAt.isEqual(assignment.assignedAt);
}

@Component({
  selector: 'app-my-mentee',
  templateUrl: './my-mentee.component.html',
  imports: [PortalContactComponent, PortalLoadingOverlayComponent, PortalHeaderComponent, PortalProfileComponent, SelectedProfileLayoutComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrls: ['../../components/mentor-portal/portal-page.scss', './my-mentee.component.scss']
})
export class MyMenteeComponent implements OnInit {
  private readonly auth = inject(Auth);
  private readonly authService = inject(AuthService);
  private readonly firestore = inject(Firestore);
  private readonly router = inject(Router);
  private readonly zone = inject(NgZone);
  private readonly destroyRef = inject(DestroyRef);
  readonly language = inject(LanguageService);
  readonly profile = signal<SharedProfileFields | null>(null);
  readonly contactDetails = computed(() => {
    const profile = this.profile();
    return { email: normalizeSharedEmail(profile?.email), phone: normalizeSharedPhone(profile?.phone) };
  });
  readonly extraSections = SHARED_PROFILE_SECTIONS.filter(({ key }) =>
    key === 'goals' || key === 'interests' || key === 'hobbies' || key === 'matchReasons'
  );
  readonly loggingOut = signal(false);

  hasExtraDetails(profile: SharedProfileFields): boolean {
    const { email, phone } = this.contactDetails();
    return Boolean(email || phone) || this.extraSections.some(({ key }) => !!this.section(profile, key));
  }

  hasProfileDetails(profile: SharedProfileFields): boolean {
    return !!(profile.cohort || profile.languages?.length || profile.summaryEn || profile.summaryHe || this.section(profile, 'personalBackground')
      || this.section(profile, 'professionalBackground') || this.section(profile, 'sharedInterests') || this.hasExtraDetails(profile));
  }

  readonly connectionTags = connectionTags;

  section(profile: SharedProfileFields, key: typeof SHARED_PROFILE_SECTIONS[number]['key']): string | undefined {
    return sharedSection(profile, key, this.language.language());
  }
  readonly state = signal<'loading' | 'empty' | 'error' | 'ready'>('loading');
  readonly accessError = signal(false);
  private stopAssignment?: () => void;
  private stopProfile?: () => void;
  private assignment: AssignmentIdentity | null = null;
  private recordedAssignment: AssignmentIdentity | null = null;
  private profileVersion = 0;
  private closed = false;

  ngOnInit(): void {
    const uid = this.auth.currentUser?.uid;
    const stopAuth = onAuthStateChanged(this.auth, user => {
      if (!user || user.uid !== uid) {
        this.zone.run(() => {
          this.close();
          void this.router.navigateByUrl('/login');
        });
      }
    });
    this.destroyRef.onDestroy(() => {
      stopAuth();
      this.close();
    });
    if (uid) void this.open(uid);
  }

  reload(): void {
    const uid = this.auth.currentUser?.uid;
    if (this.closed || !uid) return;
    this.stopAssignment?.();
    this.resetProfile('loading');
    void this.open(uid);
  }

  async logout(): Promise<void> {
    if (this.loggingOut()) return;
    this.loggingOut.set(true);
    try {
      await this.authService.logout();
      // The auth listener clears the profile and routes to login.
    } finally {
      this.loggingOut.set(false);
    }
  }

  private async open(uid: string): Promise<void> {
    try {
      const user = await getDocFromServer(doc(this.firestore, 'users', uid));
      if (this.closed) return;
      const mentorKey: unknown = user.get('mentorKey');
      if (user.get('role') !== 'mentor' || typeof mentorKey !== 'string' || !mentorKey || mentorKey.includes('/')) {
        this.state.set('error');
        return;
      }
      this.stopAssignment = onSnapshot(
        doc(this.firestore, 'mentorAssignments', mentorKey),
        { includeMetadataChanges: true },
        snapshot => this.zone.run(() => {
          if (this.closed) return;
          const data = snapshot.data();
          if (snapshot.metadata.fromCache) {
            this.resetProfile('loading');
            return;
          }
          if (data?.['accessState'] === 'approved' && this.assignment && matchesAssignment(data, this.assignment)
            && data?.['matchId'] === this.assignment.matchId) return;

          this.resetProfile('empty');
          if (data?.['accessState'] !== 'approved' || typeof data?.['menteeUid'] !== 'string' || !(data['assignedAt'] instanceof Timestamp)
            || (data['mentorUid'] !== undefined && data['mentorUid'] !== uid)) return;

          const assignment = { accessState: 'approved' as const, menteeUid: data['menteeUid'], assignedAt: data['assignedAt'], mentorUid: uid,
            matchId: typeof data['matchId'] === 'string' ? data['matchId'] : undefined };
          this.assignment = assignment;
          this.watchSharedProfile(uid, mentorKey, assignment);
        }),
        () => this.zone.run(() => this.resetProfile('error'))
      );
    } catch {
      if (!this.closed) this.state.set('error');
    }
  }

  private watchSharedProfile(uid: string, mentorKey: string, assignment: AssignmentIdentity): void {
    const version = this.profileVersion;
    this.state.set('loading');
    const subscription = watchCounterpartProfile(this.firestore, 'mentee', mentorKey, assignment).subscribe(fields =>
      this.zone.run(() => {
        if (version !== this.profileVersion) return;
        if (!fields?.displayName) {
          this.profile.set(null);
          this.state.set('empty');
          return;
        }
        this.profile.set(fields);
        this.state.set('ready');
        const recorded = this.recordedAssignment;
        if (!recorded || recorded.menteeUid !== assignment.menteeUid
          || !recorded.assignedAt.isEqual(assignment.assignedAt)) {
          this.recordedAssignment = assignment;
          void this.recordAccess(uid, mentorKey, assignment).catch(() => {
            if (version === this.profileVersion) this.accessError.set(true);
          });
        }
      }));
    this.stopProfile = () => subscription.unsubscribe();
  }

  private async recordAccess(uid: string, mentorKey: string, assignment: AssignmentIdentity): Promise<void> {
    const userRef = doc(this.firestore, 'users', uid);
    const assignmentRef = doc(this.firestore, 'mentorAssignments', mentorKey);
    await runTransaction(this.firestore, async transaction => {
      const [user, current] = await Promise.all([transaction.get(userRef), transaction.get(assignmentRef)]);
      if (this.closed || !matchesAssignment(current.data(), assignment)) return;
      const now = serverTimestamp();
      const portalAssignmentAt: unknown = current.get('portalAssignmentAt');
      const sameAccess = current.get('portalMenteeUid') === assignment.menteeUid
        && portalAssignmentAt instanceof Timestamp && portalAssignmentAt.isEqual(assignment.assignedAt);
      transaction.update(assignmentRef, {
        portalAssignmentAt: assignment.assignedAt,
        portalMenteeUid: assignment.menteeUid,
        ...(!sameAccess ? { firstPortalAccessAt: now } : {}),
        lastPortalAccessAt: now
      });
      transaction.update(userRef, {
        ...(!user.get('firstPortalAccessAt') ? { firstPortalAccessAt: now } : {}),
        lastPortalAccessAt: now
      });
    });
  }

  private resetProfile(state: 'loading' | 'empty' | 'error'): void {
    this.profileVersion++;
    this.stopProfile?.();
    this.stopProfile = undefined;
    this.assignment = null;
    this.profile.set(null);
    this.accessError.set(false);
    this.state.set(state);
  }

  private close(): void {
    this.closed = true;
    this.stopAssignment?.();
    this.resetProfile('empty');
  }
}
