# MentorMatch roadmap

## V1.0 — Matching & Onboarding

Help mentees sign in, review ranked mentor recommendations, and select one available mentor. Give program staff the tools to import match sets, onboard accounts, and manage selections and assignments.

The current baseline includes bilingual onboarding and match cards, automatic promotion of the next available mentor, a matching administration dashboard, and operator tools for imports, welcome emails, and password resets. The existing matching model is based on imported ranks and a single final assignment. See the [changelog](CHANGELOG.md) for implementation, testing, and release evidence.

## V2.0 — Relationship Intelligence & Proactive Support

Support mentors and mentees after matching. Capture useful signals through lightweight interactions and let program staff review emerging needs and coordinate support. The following 15 features are approved for scope. Their order follows the approved list. Priorities, delivery sequence, and release timing are TBD.

| ID | Approved feature | Intended outcome |
| --- | --- | --- |
| F-001 | Mentor Portal | Give mentors next actions and first-call support. Help both participants clarify mutual commitment and reach human support. |
| F-002 | Meeting Tracking | Let either participant record the first and subsequent meetings with minimal effort and reconcile duplicate reports. |
| F-003 | Relationship Feedback | Let each participant share brief feedback with clear visibility and follow-up expectations. |
| F-004 | Red Flag | Let participants raise sensitive concerns and route them to authorized human reviewers. |
| F-005 | Pause & Resume | Record temporary pauses and resumptions with clear status and history. |
| F-006 | Relationship Timeline | Show relevant meeting, goal, and status events with role-appropriate visibility. |
| F-007 | Admin Dashboard | Extend cohort and mentor availability views with Mentor Pool review, relationship activity and staff follow-up. |
| F-008 | Support Case Management | Let either participant request human help and authorized staff own, track and resolve cases. |
| F-009 | Smart Notifications | Send actionable reminders that reflect relationship state and mentor responsibility. |
| F-010 | Relationship Analytics | Report reviewed relationship indicators with definitions, coverage, and limitations. |
| F-011 | Shared Goals | Support personal goals alongside shared goals that participants agree on and update together. |
| F-012 | Mentor Copilot | Offer optional, reviewable suggestions for mentors to adapt before acting. |
| F-013 | Smart Rematching | Help staff review rematch options against Mentor Pool eligibility and current availability and approve any resulting assignment change. |
| F-014 | Weekly Digest | Summarize relevant relationship activity and next steps for approved recipients. |
| F-015 | Continuous Learning | Use reviewed outcome patterns to propose improvements to the program. |

V3 migration, security maintenance and production cutover are complete. Portal and dashboard milestones below cover part of F-001 and F-007. See the [assessment and proposed phases](docs/MENTOR_PLATFORM_2.md) before planning the remaining work.

### Mentor Portal MVP Phase 1

Give staff a cohort-scoped view of mentees, mentors, and saved selections
within the existing admin dashboard (F-001 and F-007). Phase 1 displays saved
selections as Selected and prepares labels for future verified Pending
Invitation, Invited, and Connected records.

### Mentor Portal MVP Phase 2

Give bound mentor accounts access to a bilingual My Mentee page with an
approved profile scoped to the current assignment. The profile can include reviewed
background, goals, interests, match context, and contact actions. Record portal access as
the Connected signal.

### Mentor Portal MVP Phase 3

Allow authorized operators to approve invitations from the local admin UI
and deliver them through the local Gmail workflow. Require the current
assignment. Reuse the existing approved profile or populate the account name on
confirmation. Track successful delivery and follow-up per assignment.

### Database Architecture & Migration

V3 is deployed. Four legacy collections and 75 legacy fields were removed. Production Hosting and final rules were verified. Separate retirement and invitation-tool decisions retain their own gates. The earlier migration objectives below provide historical context.

Move mentors and mentees toward symmetric profiles keyed by their Firebase
Auth UIDs. Make the assignment the source of truth for the active
relationship. Preserve participant access boundaries and keep private intake
separate from approved, assignment-scoped profile data.

Define a three-sheet Excel contract for Mentors, Mentees, and Matches.
Validate the sheets together, enrich missing cohort values from verified
sources, and report conflicts for review. Unify invitation records and
delivery handling while retaining recipient, status, and attempt history.

Maintain a living system design covering schemas, access, data ownership,
the workbook contract, and migration and rollback procedures. Back up and
reconcile users, matches, assignments, and invitations before an additive
migration. Plan all missing mentor accounts using the mentee provisioning mechanism, with no invitation sends during provisioning. Keep existing Auth UIDs and credentials intact. Limit V2 enrichment to cohort ט and migrate other profiles from live data. Retire legacy fields and
collections only after their consumers and references are resolved.

After the schema and invitation contract stabilize, introduce a local
invitation backend for authorized operators. Preserve Gmail delivery,
secure password setup, and duplicate-send and reconciliation safeguards.

## Product constraints

- Provide full Hebrew and English (HE/EN) support across all 15 features, including participant and staff workflows and outgoing communications. Apply the [shared acceptance criteria](BACKLOG.md#v2-features) in every phase.

- Keep routine reporting short. Let either participant report a meeting and count a shared meeting only once, even when both participants report it.
- Set the expectation that mentors initiate contact and follow up more proactively. Keep reporting and support access available to both participants.
- Treat inactivity as an activity signal. Review it in context and make no inference of psychological distress from inactivity alone. Require human oversight for sensitive interventions.
- Preserve the Angular and Firebase architecture and the existing ranking, selection, and assignment model. Add relationship workflows around the current match.
- Prefer Firebase free-tier compatibility. Assess read and write volume, storage, and background delivery needs before committing to an implementation.

See the [backlog](BACKLOG.md) for acceptance criteria, dependencies, relationship sensors, and decisions awaiting approval.

### V3 assignment approval

Deployed V3 separates recommendation snapshots, audience-specific details and explicit assignment approval. See the [V3 access contract](docs/DATABASE_SCHEMA.md#v3-access-and-storage).
