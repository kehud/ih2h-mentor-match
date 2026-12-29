# MentorMatch changelog

## Canonical mentee ownership

- Application and rules use `matches.menteeUid` and `users.selection` for ownership and atomic selection, with private user metadata and feedback.
- Added guarded metadata backfill and updated regression fixtures. Further retirement requires reconciliation.
- Updated [admin availability coverage](scripts/test-admin-service.mjs) for a canonical lock without an assignment, and [portal access coverage](scripts/test-mentor-portal.rules.mjs) for a stale legacy projection with and without canonical profile access.


## Production root-details retirement (T-021)

The operator confirmed production removal of 142 legacy root fields (`reasons` and `matchedAreas` on 71 match documents) with `verified=true` and zero holds. Backup `backup-e2LFbJ` was used. All 3/3 focused emulator tests passed. The final Firestore rules were restored and verified.

The [retirement tool](scripts/retire-legacy-firestore.mjs) ran separately from Hosting. The [emulator cases](scripts/import-emulator.test.mjs) cover parity, preservation, guard failures and [scoped recovery](scripts/migration-recovery.mjs) including conflicts. Other retirement holds remain open.

## Unreleased

- Prepared [single-projection retirement](scripts/retire-legacy-firestore.mjs) and [scoped recovery](scripts/migration-recovery.mjs) with typed consent preservation, exact inventory checks and a required private consumer review. The reverse projection remains inactive. Rehearsal and production execution are pending.

- Prepared [recommendation lookup retirement](scripts/retire-legacy-firestore.mjs) and [create-only recovery](scripts/migration-recovery.mjs) for 71 verified lookup children. [Test-pair maintenance](scripts/production-test-pair.mjs) no longer provisions lookups and preserves historical cleanup. The [focused emulator case](scripts/import-emulator.test.mjs) covers counts, payloads, ownership, descendants, approvals, protected records and recovery collisions. Rehearsal and production execution are pending.

- [Mentee](src/app/services/matches.service.ts) and [admin](src/app/services/admin.service.ts) readers now use only the mentee view for reasons and areas. [Test-pair creation](scripts/production-test-pair.mjs) omits the two historical maps and accepts intact older fixtures for retries and cleanup. No stored data changed. Added [normalization](src/app/models/match.model.spec.ts), [selected mentee](scripts/test-mentee-selection.mjs) and [admin cache](scripts/test-admin-service.mjs) regression cases for missing views, audience isolation and bilingual content. The operator reported 52 Angular and 67 Firestore tests passing, a successful build and manual production verification of deployment `51b3de9`.

- Extended the [read-only inventory](scripts/audit-firestore-legacy.mjs) with optional Auth, ownership, assignment, duplicate, descendant, receipt and V3 projection checks. [Archived comparisons](docs/MIGRATION_PLAN.md#phase-3-retirement-evidence) are separate from pending live verification. Syntax checked only. No audit execution or retirement in this pass.
- Local [dependency update](package.json) and [Node 24 Hosting build](.github/workflows/firebase-hosting-live.yml). Updated Firebase calls, password test isolation, translated list tracking and lazy page styles. The operator reported 50/50 Angular tests passing, a successful production build, zero npm vulnerabilities and no Firebase, NG0956 or component CSS warnings. Initial bundle size, CI and browser verification remain open. No release of these edits is recorded.

- My Mentee reads directional content from the mentor view. Exact recipient disclosures remain a contact fallback. Shared-profile deletion remains blocked pending live parity.

- Added backup-verified retirement for historical mentor status and match aliases. The scoped regression checks that alias cleanup preserves match contents, selection locks and assignments.

- TEST-pair maintenance uses canonical identity and relationship checks. Historical migration and restore workflows run in isolated emulators. The scoped restore rehearsal verifies typed mentee and mentor binding records from a protected backup.

- V2 imports use canonical mentee ownership and profiles. Client access to legacy mentee documents is retired. The cleanup runbook adds a scoped audit and backup-verified cleanup for reconciled legacy records and match aliases.

- Retired client access to the legacy mentor directory and removed directory writes from the V1 importer and reserved TEST fixture. Historical backup and recovery inputs remain available.

- The admin dashboard reads mentor email from canonical user records and names from canonical profiles. V2 import stops creating legacy directory entries. [Dashboard regression cases](scripts/test-admin-service.mjs) and [Firestore access cases](scripts/test-mentor-portal.rules.mjs) cover canonical email and participant denial.

- The transitional directory uses canonical mentor names and the existing admin-only email. Invitation approval requires a provisioned mentor UID, and dispatch verifies Auth without provisioning. Added a read-only assignment audit and updated the portal and invitation regression cases.

- The local publisher previews UID-based workbook enrichment for assigned or unassigned profiles. Bulk and UID confirmation fill only blank fields covered by the standing workbook audience policy and verified intake provenance. Assignment-scoped shared-interest display and legacy publication remain available. See the [enrichment workflow](docs/FLOWS.md#enrich-a-canonical-profile-by-uid).

- Added the cutover backfill planner, guarded apply, read-only reconciliation and version-checked rollback. The live dry run found 78 additions and zero holds. Fixed repeat-apply comparison of safe workbook integers and Firestore integer reads while retaining typed history. See the [cutover runbook](docs/MIGRATION_PLAN.md#final-cutover-backfill).

- Local admin approvals and the delivery worker use canonical `invitations` jobs. The worker blocks canonical dispatch until legacy jobs are drained, and retains original receipts for reconciliation and resend verification. See the [cutover gate](docs/FLOWS.md#invitation-cutover-gate). Rollout remains pending.

- Mentee and admin selection transactions maintain `users.selection`, the legacy pointers, the assignment, and the selected match together. The trusted reset and import scripts respect the lock. Existing selection backfill and coordinated rules and client rollout remain pending. See the [selection contract](docs/DATABASE_SCHEMA.md#direct-profile-reads-and-assignment-disclosures).

- Both portals support direct canonical profile reads and recipient-specific assignment disclosures, with legacy reads retained during migration. V2 imports maintain recommendation access lookups and the local publisher preserves consent checks. Backfill and rollout remain pending. See the [schema](docs/DATABASE_SCHEMA.md#direct-profile-reads-and-assignment-disclosures).

- The 4 December additive Firestore migration is applied and the deployed compatibility rules match the repository. The 6 December read-only audit confirmed assignments and UID references. Final cutover and legacy retirement remain pending. See the [migration status](docs/SYSTEM_DESIGN.md#migration-status) and [cutover plan](docs/FLOWS.md#approved-cutover-plan).

- Both portals use the sticky shared header and a single branded loading overlay with a spinner. Selected-profile headings remain accessible and no longer occupy a visible title row. The English and Hebrew loader text uses the existing role and verified assignment state.

- Onboarding CSV exports leave missing names and cohorts blank for both mentors and mentees. Invalid required reservation fields stop export and retain recovery state. Added [regression coverage](scripts/import-emulator.test.mjs) for optional fields, recovery, and repeat imports.

- Fixed pre-migration integration gaps. The worker validates migrated projections and records the actual dispatch UID. Migration supports isolated rehearsal and blocks inconsistent selection or delivery evidence. Live V1 writes are disabled. Added a trusted profile publisher with consent-bound preview and confirmation. Updated the import and invitation regression cases. Verification is pending.

- Added UID profile compatibility across both portals and admin while preserving legacy selection transactions and invitation approval. Assignment records now drive relationship display. Updated [portal UI cases](src/app/pages/matches/matches.component.spec.ts), [admin integration cases](scripts/test-admin-service.mjs), and [selection rules cases](scripts/test-first-events.rules.mjs). Rollout and verification are pending.

- Added the [V2 Excel importer](scripts/import-v2.mjs) with whole-workbook validation, private profile enrichment, Auth UID reuse and guarded recommendation replacement. Updated [import regression cases](scripts/import-emulator.test.mjs) for invalid workbooks, protected assignments, idempotency, and credential preservation. Operational verification is pending.

- Added [transitional Firestore rules](firestore.rules) for UID profiles, migrated assignments, and private invitation history alongside the legacy portal flows. Updated the [mentor portal rules cases](scripts/test-mentor-portal.rules.mjs) for mixed-schema queries, revoked access, and private data boundaries. The compatibility rules were deployed on 4 December.

- Implemented a separately confirmed [additive migration executor](scripts/migration-execute.mjs). It validates a fresh backup and live plan, resumes reserved Auth provisioning, and journals reversible Firestore changes. The production apply is recorded in the migration status above. See the [execution and rollback commands](docs/MIGRATION_PLAN.md#apply-and-resume).

- Added a read-only local [recovery backup and cohort ט planner](scripts/migration-recovery.mjs). The commands export Firestore records and Auth metadata, validate the V2 workbook, and record conflicts and protected assignments without applying changes. The read-only dry run produces an all-mentor provisioning roster, UID migration operations, cohort ט enrichment, and review holds. See the [runbook](docs/FLOWS.md#local-backup-and-dry-run-commands).

- My Mentor’s next steps reflect the current assignment’s invitation and portal access in English and Hebrew. Mentees use their existing assignment access. See the [dashboard case](src/app/pages/matches/matches.component.spec.ts).

- My Mentor and My Mentee share the selected-profile layout, connection tags, and expandable details. My Mentee uses the existing saved language preference. Each page still loads its own role-specific data. See the [selected-profile layout](src/app/components/mentor-portal/selected-profile-layout.ts) and [My Mentee layout case](src/app/pages/my-mentee/my-mentee.component.spec.ts).

- Password setup and reset show bilingual confirmation and a three-second login handoff. My Mentee and My Mentor share the branded header and profile card. Connected relationships retain Details and block resends at approval and delivery. Updated [handoff cases](src/app/pages/password-setup/password-setup.component.spec.ts), [portal layout cases](src/app/pages/my-mentee/my-mentee.component.spec.ts), and [delivery cases](scripts/mentor-invitations.test.mjs).

- Invitation confirmation reuses the approved profile for the current assignment or automatically shares the mentee’s account name. Relationships shows the last successful send and flags mentors still unconnected after seven days. Explicit resends create a new job and fresh setup link. Added [rules cases](scripts/test-mentor-portal.rules.mjs) for name-only projection and duplicate prevention and a [worker resend case](scripts/mentor-invitations.test.mjs).

- My Mentee shows approved background, goals, interests, hobbies, match context, and optional Email and WhatsApp actions. Authorized local operators can publish reviewed fields or publish and queue the invitation together. Added [assignment and allowlist cases](scripts/test-mentor-portal.rules.mjs) and [invitation privacy coverage](scripts/mentor-invitations.test.mjs).

- Mentor invitations use the welcome email layout, with English copy and a highlighted card that shows only the approved mentee display name. A local HTML preview uses sample names and a placeholder password link. See the [shared email template](scripts/email/program-template.mjs) and [invitation cases](scripts/mentor-invitations.test.mjs).

- Mentor Portal Phase 3 adds operator approval in localhost Relationships and a local provisioning and Gmail delivery command. Invitation state and timestamps are scoped to the assignment. Added [authorization and duplicate approval cases](scripts/test-mentor-portal.rules.mjs) and [worker retry and conflict cases](scripts/mentor-invitations.test.mjs).

- All three admin tabs use compact tables. Staff can review selection progress in Mentees and assignment and invitation lifecycle status in Relationships. Dates use DD/MM/YYYY. Details dialogs hold contact information and full timestamps. See the [admin view](src/app/pages/admin/admin.component.html) and [admin browser cases](src/app/pages/admin/admin-cohorts.spec.ts).

- Restored the sortable Mentees table, selected-mentor details, and timestamps. View Top 3 opens an in-page dialog with existing match actions and expandable additional matches. Updated [admin browser cases](src/app/pages/admin/admin-cohorts.spec.ts) for modal behavior and narrow Hebrew table scrolling.

- Mentor Portal Phase 2 adds mentor sign-in routing, a bilingual My Mentee page, assignment-scoped approved shared profiles, and server-recorded portal access for Connected status. Added [role routing cases](src/app/guards/auth-routing.spec.ts) and [Firestore rules cases](scripts/test-mentor-portal.rules.mjs) for binding, revocation, and access timestamps. Phase 2 validation commands were not run.

- Mentor Portal Phase 1 adds Mentees, Mentors, and Relationships tabs with shared cohort filtering, clickable counters, and expandable records. Relationships uses saved selections for Selected. The dashboard reuses its existing Firestore snapshot and retains match management and Excel exports. See the [admin dashboard](src/app/pages/admin/admin.component.html) and [admin service](src/app/services/admin.service.ts).
- Browser regressions cover shared filters, keyboard tab navigation, verified relationship counts, workbook output, and narrow Hebrew layout. Firestore emulator tests cover mentor cohort membership and global availability as well as existing selection, assignment, and removal workflows. See the [admin browser tests](src/app/pages/admin/admin-cohorts.spec.ts) and [service tests](scripts/test-admin-service.mjs).
- Password setup confirms the saved password in Hebrew and English before attempting automatic login navigation. A direct login link remains available when navigation fails and on expired or consumed links. Recovery emails now carry the current app's login URL back from Firebase's hosted reset page. See the [setup flow](src/app/pages/password-setup/password-setup.component.ts) and [handoff tests](src/app/pages/password-setup/password-setup.component.spec.ts).
- Route guards wait for Firebase Auth to restore the session. Returning administrators go to the admin dashboard, and signed-out visitors to protected routes go to `/login`. The mentee dashboard also redirects if the session ends in another tab. See the [route guards](src/app/guards/auth.guard.ts) and [routing tests](src/app/guards/auth-routing.spec.ts).
- The mentor confirmation dialog displays the mentor's first name in Hebrew and English. The success dialog keeps its name-free confirmation. See the [dashboard](src/app/pages/matches/matches.component.html).
- The mentee dashboard shows a **My Mentor** view once a selection is saved. It keeps the chosen mentor's profile and introduction next steps visible on return. The confirmation dialog names the mentor, and a successful submission opens a one-time confirmation with a **View my mentor** button. Both dialogs and the view support Hebrew and English. Clearing the selection as an admin restores recommendations. See the [dashboard](src/app/pages/matches/matches.component.html).
- Failed submissions reconcile against the server. A saved identical choice counts as success, a different saved choice shows the already-selected message, and a competing assignment shows the unavailable message and refreshes the available matches. See the [matches service](src/app/services/matches.service.ts).
- Browser tests cover cancellation, double-clicks, the one-time success dialog, the selected mentor's full profile, reload, Hebrew RTL, and returning to recommendations after a clear. Firestore emulator regressions cover concurrent tabs, competing mentees, and retrying a saved choice. See the [browser tests](src/app/pages/matches/matches.component.spec.ts) and [emulator tests](scripts/test-mentee-selection.mjs).

## V1.0 — Matching & Onboarding

This baseline describes repository commit `da9c562`. **Implemented** means the capability exists in source. **Tested** identifies what the checked-in tests exercise. **Released** identifies the artifact with deployment evidence. The version heading describes product scope.

### Implemented

| Capability | Repository evidence |
| --- | --- |
| Bilingual sign-in, password setup, and recovery | Hebrew and English login and password setup screens, Firebase Auth action-code validation and password setup, plus Firebase's built-in recovery email. See [routes](src/app/app.routes.ts), [password setup](src/app/pages/password-setup/password-setup.component.ts), and [Auth service](src/app/services/auth.service.ts). |
| Ranked mentee recommendations | Displays up to three available mentors in original rank order. Live assignment changes promote the next available match. Existing selections stay visible and locked. The display cap leaves imported match documents intact. See the [dashboard](src/app/pages/matches/matches.component.ts) and [matches service](src/app/services/matches.service.ts). |
| Match feedback, final selection, and first events | Mentees can mark a candidate as not of interest or undo it within the feedback action limit. Final selection atomically updates the match, mentee profile, and exclusive assignment. First login and first selection timestamps are recorded and protected. See the [matches service](src/app/services/matches.service.ts), [Auth service](src/app/services/auth.service.ts), and [Firestore rules](firestore.rules). |
| Matching administration | Admins can view cohort statistics, filter and sort mentees, export dashboard data, review mentor availability and match details, manage selections, and remove eligible matches. Removal is guarded against current selections and assignments in the service and repository rules. See the [admin page](src/app/pages/admin/admin.component.ts) and [admin service](src/app/services/admin.service.ts). |
| Workbook import and account provisioning | The operator can preview or replace the complete match set for each workbook mentee. Existing Auth accounts are reused. Replacement clears current selections and owned assignments for the affected mentees and preserves first-selection history. See the [import script](scripts/import-matches.mjs) and [operator documentation](README.md#replace-matches-by-mentee-email). |
| Administrative password reset | The operator can preview or rotate passwords by email while retaining account UIDs, profiles, selections, and assignments. Reset session records cooperate with Firestore rules to block stale access. See the [reset script](scripts/reset-passwords.mjs) and [reset session handling](scripts/password-reset-session.mjs). |
| Operator-run welcome and reset emails | The local CLI can select recipients from private CSV exports or Firestore, preview recipients, and send one-time password setup links through Gmail. Delivery tracking helps avoid duplicate attempts. See the [mailer](scripts/send-welcome-emails.mjs) and [operator documentation](README.md#send-setup-and-reset-emails-locally). |

### Tested

The browser, Firestore rules and admin service, import, password reset, and mailer suites passed locally for this baseline (98 tests).

- Browser tests cover ranked fallback, fewer than three available matches, an existing lower-ranked selection, admin cohort filters and exports, match removal, login feedback, and password action parsing. See [matches tests](src/app/pages/matches/matches.component.spec.ts), [admin cohort tests](src/app/pages/admin/admin-cohorts.spec.ts), [admin removal tests](src/app/pages/admin/admin.component.spec.ts), [login tests](src/app/pages/login/login.component.spec.ts), and [password action tests](src/app/pages/password-setup/password-action.spec.ts).
- Local Firestore emulator tests cover protected match removal, selection and assignment transactions for admin operations, immutable first events, and reset-session access restrictions. See [rules tests](scripts/test-match-removal.rules.mjs), [admin service tests](scripts/test-admin-service.mjs), [first-event tests](scripts/test-first-events.rules.mjs), and [reset-session rules tests](scripts/test-password-reset-sessions.rules.mjs).
- The import and reset suites exercise local Auth and Firestore for account reuse, complete match replacement, password setup, reset recovery, and retry behavior. Mailer tests use mocks for delivery, recipient validation, action-link handling, and duplicate-send protection. See [import tests](scripts/import-emulator.test.mjs), [password reset tests](scripts/reset-passwords-emulator.test.mjs), and [mailer tests](scripts/send-welcome-emails.test.mjs).

### Released

- **Firebase Hosting web application.** The [live Hosting workflow](.github/workflows/firebase-hosting-live.yml) successfully built and deployed `da9c562` to the live Hosting channel, including the ranked mentee dashboard and the existing sign-in, password setup, and admin pages. [Successful deployment run](https://github.com/kehud/ih2h-mentor-match/actions/runs/47119667061)
- **Firestore rules and operator tools.** Current production activation of the repository rules and execution of the import, password reset, and Gmail operator tools are unverified by the Hosting workflow. The [repository's admin maintenance notes](README.md#admin-match-and-mentor-maintenance) record a historical rules mismatch for admin match removal.

The V2 relationship capabilities are tracked in the [roadmap](ROADMAP.md#v20--relationship-intelligence--proactive-support) and [backlog](BACKLOG.md#v2-features).

## V3 matching

Added explicit assignment approval, exact audience match views, approved canonical profiles and guarded V3 import and backfill. The operator reports V3 deployed at `bb313bc` and subsequent removal of four legacy collections and 75 legacy fields. Operator scripts run separately from Hosting.
