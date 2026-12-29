# Mentor Platform 2.0

The operator confirmed completion of V3 migration, security maintenance and production cutover, including verification of Hosting and final Firestore rules. This static assessment covers local main at `59ae100`. It does not identify a deployed commit or certify separate operator tools.

The [roadmap](../ROADMAP.md) approves feature scope. The [backlog](../BACKLOG.md) owns acceptance criteria, task IDs and open decisions. Sequence and storage options below are proposals.

## Coverage against the full outcome

Two features are partial and thirteen are missing. No feature meets its entire 2.0 outcome in the reviewed source. Partial means a usable subset exists. Missing means the relationship workflow is absent even where a related capability exists. Paths below are repository-relative.

| ID and feature | Status | Evidence and gap |
| --- | --- | --- |
| F-001 Mentor Portal | Partial | `src/app/pages/my-mentee/my-mentee.component.ts` shows approved profile and contact actions and records access. Mutual commitment, first-call guidance and human support entry points are missing. |
| F-002 Meeting Tracking | Missing | `src/app/models/relationship-status.model.ts` tracks connection. No first-meeting tracking or reconciliation of reports from either party. |
| F-003 Relationship Feedback | Missing | `src/app/services/matches.service.ts` records recommendation decisions and counts actions. No two-sided relationship check-in or audience notice. |
| F-004 Red Flags | Missing | `firestore.rules` has no participant concern submission or restricted triage path. |
| F-005 Pause & Resume | Missing | `src/app/services/admin.service.ts` changes access and clears selections. Neither operation records a temporary pause or controls reminders. |
| F-006 Relationship Timeline | Missing | `src/app/models/relationship-status.model.ts` derives one status, without an ordered participant history. |
| F-007 Admin Dashboard | Partial | `src/app/pages/admin/admin.component.ts` and `src/app/services/admin.service.ts` cover cohorts, assignment-based availability, approvals and connection evidence. Mentor Pool eligibility, activity and follow-up views remain open. |
| F-008 Support Case Management | Missing | `src/app/app.routes.ts` and `firestore.rules` expose no human support intake, case ownership, restricted history or resolution workflow. |
| F-009 Smart Notifications | Missing | `scripts/mentor-invitations.mjs` handles invitations. No preference-aware reminders tied to activity and pauses. |
| F-010 Relationship Analytics | Missing | `src/app/services/admin.service.ts` reports matching state. No defined relationship measures, eligible populations or coverage reports. |
| F-011 Shared Goals | Missing | `src/app/models/shared-mentee-profile.model.ts` presents profile context. Profile goals do not provide personal goal tracking, shared agreement or progress history. |
| F-012 Mentor Copilot | Missing | `src/app/pages/my-mentee/my-mentee.component.html` has no suggestion review or editing flow. |
| F-013 Smart Rematching | Missing | `src/app/services/admin.service.ts` supports manual removal and selection. No reviewed Mentor Pool candidate refresh or handoff. |
| F-014 Weekly Digest | Missing | `scripts/mentor-invitations.mjs` and `.github/workflows/firebase-hosting-live.yml` provide no periodic role-specific summary or per-period delivery control. |
| F-015 Continuous Learning | Missing | `src/app/pages/admin/admin.component.ts` has no outcome review, improvement proposal or decision record. |

**HE/EN coverage is partial.** The [language service](../src/app/services/language.service.ts) supports Hebrew and English and switches document direction. The [admin template](../src/app/pages/admin/admin.component.html) still includes literal English labels such as “Available” and “Availability”. Apply the [bilingual acceptance criteria](../BACKLOG.md#v2-features) to every phase, including staff tools and delivery.

## Current architecture

```mermaid
flowchart LR
  CI[Push to main] --> H[Firebase Hosting]
  H --> UI[Angular role pages]
  UI --> Auth[Firebase Auth]
  UI --> S[Angular services and profile readers]
  S --> R[Firestore rules]
  R --> DB[(Firestore)]
  I[Trusted workbook importer] --> DB
  W[Local invitation worker] <-->|Jobs and evidence| DB
  W --> G[Gmail]
```

[Routes](../src/app/app.routes.ts) gate navigation. [Rules](../firestore.rules) enforce ownership and exact reads. The [Hosting workflow](../.github/workflows/firebase-hosting-live.yml) installs dependencies, builds and publishes live on main pushes. It has no test step, rules deploy or worker release. The [proposed CI test gate](../BACKLOG.md#proposed-infrastructure) is independent of the product phases.

## Existing data model

Selected V3 paths only. Arrows indicate references or access conditions, without implying embedded profile copies. See the [storage contract](DATABASE_SCHEMA.md#v3-access-and-storage).

```mermaid
flowchart TD
  U["users · selection"] -->|selected match| M["matches · menteeUid"]
  M --> V["menteeView/details"]
  M --> D["mentorView/details"]
  A["mentorAssignments · mentorKey"] -->|matchId| M
  A -->|approved pair| P["mentorProfiles and menteeProfiles · UID"]
  A --> X["disclosures · recipient UID"]
  A -->|invitationId| I[invitations]
  T["privateIntake · client access denied"]
```

## Proposed storage options only

No new collection, field, document ID or permission is approved. These conceptual collection names illustrate separation of audiences. T-001 must address reassignment of the same mentor key and repeat pairings before choosing paths.

```mermaid
flowchart LR
  K[Proposed assignment instance reference] --> M[meetingReports]
  M -->|reconcile| E[meetings]
  K --> F[relationshipFeedback]
  K --> G[sharedGoals]
  K --> P[pauseEvents]
  K --> C[restricted concerns]
  C --> S[restricted supportCases]
```

Compare a single meeting record with separate reports against retry, conflict and privacy requirements. Estimate reads and writes for one report, a retry, a second reporter and a dashboard page. Prefer bounded queries and deriving timeline entries from visible records before duplicating events. Keep restricted content out of participant feeds and delivery payloads.

## Current selection and proposed reporting

```mermaid
flowchart TD
  subgraph current["Current V3"]
    R[Own recommendations and mentee details] --> S[Atomic selection and assignment]
    S --> A{Admin approves exact assignment?}
    A -->|No| B[Counterpart access closed]
    A -->|Yes| C[Approved counterpart access]
    C -->|Revoked or replaced| B
  end
  subgraph proposed["Proposed meeting flow"]
    D[Either participant reports] --> E{Retry or duplicate?}
    E -->|Confirmed| F[Reuse meeting]
    E -->|Distinct| G[Record meeting]
    E -->|Unclear| H[Review conflict]
    F --> I[Count once]
    G --> I
  end
  C -.->|Eligibility policy TBD| D
```

Approval binds both UIDs, match ID and exact assignment timestamp. Invitation delivery is independent. Portal access establishes Connected only. Mutual commitment, first contact and a first meeting are separate milestones. Whether a first call qualifies as a meeting remains open. Future reporting eligibility and historical access after revocation remain open.

## Proposed phases and decision points

1. **Access and reporting** — Extend F-001 and design F-002, F-003 and F-005. Start with T-001 and T-003. Define how both parties express commitment and how mentors prepare for and initiate the first call. Keep V3 access approval independent. Decide who may read or write during pending, approved, paused, revoked and replaced assignments, including retention and exports. T-002 needs retry, simultaneous report, distinct same-day meeting and dispute examples. Check how corrections and late reports affect the first meeting without counting it twice. Agree feedback audiences and pause authority.
2. **Support and history** — Define reviewer authority, coverage and escalation (T-004) before F-008 and F-004. Connect both participants to human help through F-001 and distinguish routine requests from sensitive concerns. Define Mentor Pool membership and mentor availability across cohorts for F-007. Agree activity indicators with T-005. Resolve personal goal visibility and shared goal agreement for F-011 before including authorized goal, first-meeting and pause events in F-006.
3. **Reporting and delivery** — Validate cohort denominators, missing data and observation windows for F-010 (T-005). Distinguish an unreported first meeting from confirmed inactivity. Assess cost, consent, channels and retry limits (T-006) before F-009 and F-014. Reminders must respect pauses and mentor initiative. Digests depend on visible timeline content.
4. **Assisted decisions** — Set permitted inputs, cost and mentor review for F-012. Use F-007 availability and cohort constraints when reviewing Mentor Pool candidates for F-013. Resolve consent and staff-approved transitions (T-007). F-015 depends on validated F-010 outcomes and an approval owner. Preserve matching logic and human oversight.

## Verification baseline

Static review only. [Portal rules tests](../scripts/test-mentor-portal.rules.mjs) cover approval, stale assignments, restricted reads and invitations. [Admin tests](../scripts/test-admin-service.mjs) cover cohort filtering, selection integrity and assignment-specific connection evidence. The [portal spec](../src/app/pages/my-mentee/my-mentee.component.spec.ts) checks rendering. See also [selection](../scripts/test-mentee-selection.mjs), [removal](../scripts/test-match-removal.rules.mjs) and [import](../scripts/import-emulator.test.mjs) tests.

For the first implementation, add denial cases for unrelated users and replaced assignments, role-specific UI tests and concurrent reporting tests. Include a repeat pairing with the same UIDs and a different assignment timestamp.
