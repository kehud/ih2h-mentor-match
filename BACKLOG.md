# MentorMatch backlog

Feature IDs (`F-xxx`), task IDs (`T-xxx`), and sensor IDs (`S-xxx`) are permanent. Keep IDs when titles, scope, or status change. Order follows the approved feature list. Dependencies are proposed planning links and should be confirmed during refinement.

**Status.** Planned means scope is approved and implementation is pending. Discovery means the work defines an unresolved part of the product. All V2 priorities are TBD. Acceptance criteria describe observable behavior, with policy choices and numeric targets left open.

## V1 tasks

| ID | Task | Status | Priority | Dependencies | Acceptance criteria | Open decisions |
| --- | --- | --- | --- | --- | --- | --- |
| T-008 | Confirm and reconcile final mentor selection | Implemented | TBD | V1 mentee profile and assignment transaction | The saved profile shows a bilingual confirmation and the chosen mentor without navigation. Concurrent failures report a verified saved choice or unavailable mentor. Repeat submissions preserve the original choice, and an admin clear restores the controls. | None. |
| T-009 | Show My Mentor after selection | Implemented | TBD | T-008 | On the existing route, confirmation names the mentor and a successful submission opens a one-time success dialog. The saved profile shows only the selected mentor and what happens next, in Hebrew or English. An admin clear returns the mentee to recommendations. | None. |
| T-010 | Restore role-based navigation and first-name confirmation | Implemented | TBD | T-009, Firebase Auth session and user role | Routes wait for Auth restoration. Guests go to login, restored admins go to the admin dashboard, and restored mentees keep access to their matches. An open mentee page returns to login on sign-out. Selection dialogs never show a mentor surname. | None. |
| T-011 | Preserve password setup success and return to login | Implemented | TBD | Firebase Auth password setup and T-010 | After Firebase saves the password, the setup page shows a bilingual success state with a direct login link even if automatic navigation fails. Expired or used links also offer login. Firebase recovery emails carry the current app's login URL. | None. |

## V2 features

See the [implementation assessment](docs/MENTOR_PLATFORM_2.md) for evidence and gaps. Planned features lack the relationship workflow. Existing milestones count toward partial coverage.

**HE/EN acceptance for F-001–F-015.** Verify equivalent actions, permissions and outcomes in Hebrew (RTL) and English (LTR) for mentors, mentees and staff. Cover navigation, guidance, forms, errors, empty states, confirmations, support, reports, suggestions, notifications and digests. Check mixed-direction names, dates and contact links. Preserve user-authored text. Language selection for delivery, fallback and translation of free text remain TBD.

| ID | Feature | Status | Priority | Dependencies | Acceptance criteria | Open decisions |
| --- | --- | --- | --- | --- | --- | --- |
| F-001 | Mentor Portal | Partial (Phase 3 implemented) | TBD | T-001, T-012 | Mentors see their own next actions and first-call guidance for initiating contact. Both parties can express their commitment, review expectations and reach human support (F-008). Cross-relationship access is denied. | Commitment wording, timing, effects, first-call content, support entry points and participant views are TBD. |
| F-002 | Meeting Tracking | Planned | TBD | T-001, T-002 | Either participant can log a meeting in a short flow. Identify the first meeting once per assignment from reconciled reports. A portal visit or contact click alone never qualifies. Retries and reconciled duplicate reports count as one meeting, and conflicting reports can be reviewed. | First-call qualification, out-of-order corrections, required fields, matching window and edit or dispute workflow are TBD. |
| F-003 | Relationship Feedback | Planned | TBD | T-001, T-003 | Either participant can submit brief feedback and see who can access it before submitting. Missing feedback is distinguishable from negative feedback. | Prompts, scales, timing, and sharing defaults are TBD. |
| F-004 | Red Flag | Planned | TBD | T-003, T-004, F-008 | A participant can flag a concern. An authorized reviewer can triage and record a decision. Inactivity alone cannot create a distress assessment. | Categories, triage thresholds, escalation, coverage, and response expectations are TBD. |
| F-005 | Pause & Resume | Planned | TBD | T-001 | Authorized participants can pause and resume with a recorded status change. Reminders honor a pause. | Allowed actors, consent, reasons, and end states are TBD. |
| F-006 | Relationship Timeline | Planned | TBD | T-001, T-003, F-002, F-005 | Events appear in order and only permitted details are visible to each role. A reconciled meeting appears once. | Event types, detail visibility, and retention are TBD. |
| F-007 | Admin Dashboard | Partial (Phase 1 implemented) | TBD | T-012, T-001, T-003, T-005 | Staff can review Mentor Pool availability, approved activity and follow-up by cohort. Filtering cannot release a mentor assigned in another cohort or change ranking. Restricted details stay access-controlled. | Pool membership, availability updates, cohort boundaries, follow-up and indicators are TBD. |
| F-008 | Support Case Management | Planned | TBD | T-003, T-004 | Either participant can request human support without raising a red flag. Authorized staff can triage, assign, update, and close a case with an audit trail and controlled access. | Intake channels, response expectations, owners, roles, case states, and escalation or reopening rules are TBD. |
| F-009 | Smart Notifications | Planned | TBD | T-004, T-006, F-005 | Mentor follow-up reminders honor relationship status and preferences. Retries avoid repeat sends. Sensitive messaging requires human review. | Channels, triggers, timing, limits, and error handling policy are TBD. |
| F-010 | Relationship Analytics | Planned | TBD | T-003, T-005 | Reports show approved metrics with observation windows, eligible populations, and missing-data handling. Results reconcile with source events. | Metric definitions, aggregation, thresholds, and audience are TBD. |
| F-011 | Shared Goals | Planned | TBD | T-001, T-003 | Participants can set personal goals, agree on shared goals and track progress and history for each within the permitted audience. A personal goal alone does not establish joint agreement. | Ownership, personal goal visibility, sharing consent, templates, progress scale and review timing are TBD. |
| F-012 | Mentor Copilot | Planned | TBD | T-003, T-004, F-001 | Mentors can review, edit, or ignore suggestions. The Copilot cannot send messages or initiate sensitive interventions on its own. | Suggestion scope, data boundaries, evaluation, and provider or cost are TBD. |
| F-013 | Smart Rematching | Planned | TBD | T-004, T-007, F-005, F-007 | Staff can review rematch options, recheck Mentor Pool eligibility and availability across cohorts and approve an explicit transition. The existing ranking and assignment integrity checks remain in force. | Eligibility, consent, handoff, and how refreshed candidates enter the matching model are TBD. |
| F-014 | Weekly Digest | Planned | TBD | T-003, T-006, F-006 | A digest uses role-appropriate activity and next steps. Retries avoid repeated delivery for the same period. | Recipients, delivery day and time, channel, content, and preferences are TBD. |
| F-015 | Continuous Learning | Planned | TBD | T-004, T-005, F-010 | Staff can review patterns, propose changes, and record approval before changes affect workflows or matching. | Review cadence, success measures, approval owner, and evaluation method are TBD. |

## Cross-feature tasks

| ID | Task | Status | Priority | Dependencies | Acceptance criteria | Open decisions |
| --- | --- | --- | --- | --- | --- | --- |
| T-001 | Define relationship identity and access | Discovery | TBD | V1 matching and assignment | Define participant and staff access tied to an existing assignment. Cover authorization, relationship history, and compatibility with existing data. | Mentor sign-in, identity mapping, and relationship lifecycle are TBD. |
| T-002 | Design meeting deduplication | Discovery | TBD | T-001 | Describe tests for retries, simultaneous reports, two distinct nearby meetings, corrections, and conflicts that need review. Preserve attribution for both reporters. | Event identity, matching tolerance, and merge authority are TBD. |
| T-003 | Define privacy, visibility, and retention | Discovery | TBD | T-001 | Document who can see, export, or remove each class of feedback, events, and support records. Minimize collected data. | Consent, access, audit, and retention policies are TBD. |
| T-004 | Design human review and escalation | Discovery | TBD | T-003 | Document the authorized reviewer, review record, and safe handling of sensitive concerns. Include an inactivity-only scenario with no distress inference. | Reviewer coverage, routes, service expectations, and approval roles are TBD. |
| T-005 | Specify and validate relationship sensors | Discovery | TBD | T-001, T-003 | Approve each signal's source, meaning, coverage, window, and missing-data treatment before using it in reporting or automation. Test against known examples. | See sensor register. All definitions and thresholds are TBD. |
| T-006 | Evaluate notifications and free-tier feasibility | Discovery | TBD | T-003 | Estimate Firebase reads, writes, storage, and scheduling needs for reminders and digests. Verify preference handling and duplicate-send protection before enabling delivery. | Delivery mechanism, capacity targets, and any paid infrastructure decision are TBD. |
| T-007 | Define the rematching transition | Discovery | TBD | T-001, T-003, T-004 | Specify how to review, approve, and audit a transfer while keeping history and enforcing existing assignment integrity. | Candidate source, consent, closure rules, and override permissions are TBD. |
| T-012 | Extend admin dashboard for Mentor Portal Phase 1 | Implemented | TBD | V1 matching and assignment | Mentees, Mentors, and Relationships share a cohort filter. Staff can filter via counters, sort the mentee table, expand secondary details, review saved selections, and use matching actions in the recommendations dialog and existing Excel exports. | Evidence requirements and transitions for the later relationship statuses are TBD. |
| T-013 | Add the assignment-scoped Mentor Portal | Implemented | TBD | T-001, T-012 | A bound mentor can open the approved shared profile in English or Hebrew. Assignment removal and replacement revoke access. Verified portal activity records Connected for the current assignment. | Invitation workflow and delivery are TBD. |
| T-014 | Approve and deliver mentor invitations locally | Implemented | TBD | T-013 | An authorized operator queues one invitation at a time per assignment. An explicit resend follows a recorded successful send. The dashboard shows the last successful send and flags unconnected mentors after seven days. Uncertain deliveries require reconciliation. | Operational rollout pending. |
| T-015 | Complete approved My Mentee profile | Implemented | TBD | T-013, T-014 | Invitation confirmation reuses previously approved fields for the current assignment or automatically shares the existing account name. Optional Email and WhatsApp actions use approved contact fields. | None. |


## Proposed infrastructure

| ID | Task | Status | Priority | Dependencies | Acceptance criteria | Open decisions |
| --- | --- | --- | --- | --- | --- | --- |
| T-025 | Gate live Hosting deployment on CI tests | Proposed | TBD | Existing Hosting workflow and test scripts | Require successful Angular and Firestore emulator suites for the same revision before live Hosting deployment. A failed, skipped or cancelled required suite blocks deployment. Keep test data isolated from production. | Trigger policy, additional suites, runtime setup and required PR checks are TBD. |

## Database Architecture & Migration

| ID | Task | Status | Priority | Dependencies | Acceptance criteria | Open decisions |
| --- | --- | --- | --- | --- | --- | --- |
| T-016 | Define UID-based profiles and assignment ownership | V3 deployed | TBD | T-001, T-013 | Mentor and mentee profiles use existing Auth UIDs. The assignment is the source of truth for the current pairing and lifecycle evidence. Private intake stays separate from approved assignment-scoped data. | Target paths and access boundaries are documented. Transitional rules, app compatibility, and the trusted publisher are implemented. Mixed-schema verification, recorded consent, and legacy retirement remain open. |
| T-017 | Define the three-sheet workbook contract and cohort enrichment | Importer implemented, verification pending | TBD | T-016 | Mentors, Mentees, and Matches have documented columns, keys, types, and cross-sheet validation. Preview reports missing records, duplicate keys, and cohort conflicts. Enrichment fills missing values from verified sources without overwriting stored cohorts. | The V2 command supports the documented contract and guarded replacement. Verify mixed-schema regressions and the workbook time basis for new matches before rollout. |
| T-018 | Unify invitation records and delivery evidence | Implemented locally, rollout pending | TBD | T-014, T-016 | Invitation history reconciles to its assignment and recipient. Approval, attempts, successful sends, resends, and ambiguous delivery outcomes remain distinguishable. Participants see only permitted lifecycle summaries. | Migration copies verified delivery evidence to non-dispatchable history. Drain and disable legacy workers before canonical rollout. Verify structured receipt backfill and coordinated rules/worker rollout. Preserve originals pending separate retirement approval. |
| T-019 | Maintain a living system design | Ongoing | TBD | T-016, T-017, T-018 | Versioned documentation describes schemas, source-of-truth relationships, access rules, import/export contracts, and operator procedures. Work that changes a contract updates its design documentation. | Document location and owner are TBD. |
| T-020 | Migrate live records safely | V3 migration complete | TBD | T-016, T-017, T-018, T-019 | Backup, dry run, staged compatibility, reconciliation, and rollback are documented. Existing users, Auth UIDs, credentials, matches, assignments, and invitation history are preserved. | Applied on 4 December 2026. The 6 December audit verified the live receipt and compatibility rules. The profile and invitation cutover was reported deployed on 9 December. Canonical mentee ownership and legacy retirement remain pending. See the [migration plan](docs/MIGRATION_PLAN.md). |
| T-021 | Retire legacy fields and collections | Partial retirement, root details retired in production, archived mentor parity verified (2/2) | TBD | T-020 | References and readers are reconciled, archived data is recoverable, and obsolete records are retired only after reconciliation and rollback checks pass. | Retirement timing and archive retention are TBD. |
| T-022 | Add the local invitation backend | Planned | TBD | T-018, T-019, T-020 | Authorized operators can run the local invitation workflow against the migrated schema. Gmail delivery, secure password setup, duplicate protection, and reconciliation remain intact. | Local backend interface and operational ownership are TBD. |
| T-023 | Add Firestore-only counterpart sharing | V3 deployed, lookup retirement separate | TBD | T-016, T-019 | Use safe recommendation snapshots and separate audience views. Require exact assignment approval for canonical counterpart profiles and recipient disclosures. Preserve passed recommendations and pre-selection contact isolation without recommendation lookups. | UID and bulk workbook enrichment use the standing audience policy. Review the bulk preview and reconcile disclosures before rollout. |
| T-024 | Cut over canonical selection and portal readers | V3 cutover complete | TBD | T-020, T-023 | Switch match ownership and selection to their canonical fields, and keep private operational metadata on users. | The operator confirmed production cutover. Legacy retirement remains separate. See the [migration plan](docs/MIGRATION_PLAN.md#canonical-mentee-ownership-release). |

## Relationship sensors

All sensors are in **Discovery** under `T-005`. Priority, metric definition, measurement window, and thresholds are **TBD** for every sensor. Candidate evidence describes possible inputs. Missing data stays visible as unknown. No signal independently authorizes a sensitive intervention.

| ID | Sensor | Candidate evidence | Acceptance criteria | Open definition or decision |
| --- | --- | --- | --- | --- |
| S-001 | Engagement | Approved participant activity events | Validate that recorded activity is attributable and missing activity is represented explicitly. | Qualifying actions, weighting, denominator, and window are TBD. |
| S-002 | Meeting frequency | Reconciled meeting records | Count each meeting once, including when both parties report it. The first meeting contributes one meeting to the total. | Reporting period, eligible relationship states, and expected cadence are TBD. |
| S-003 | Meeting quality | Optional meeting-specific feedback | Keep missing responses separate and limit visibility to approved roles. | Prompt, scale, aggregation, and minimum response coverage are TBD. |
| S-004 | Inactivity | Time since an approved activity event | Account for pauses and incomplete data. An inactivity signal alone cannot imply psychological distress. | Qualifying activity, clock, exemptions, and thresholds are TBD. |
| S-005 | Satisfaction | Optional relationship check-ins | Distinguish missing responses and retain each participant's input according to access rules. | Prompt, scale, audience, and aggregation are TBD. |
| S-006 | Goal progress | Shared goal updates | Trace a reported value to approved goal events and distinguish absent goals from absent progress updates. | Progress units, rollup, and handling of changed goals are TBD. |
| S-007 | Red flags | Submitted concerns and human-reviewed dispositions | Restrict access and distinguish a submitted flag from a reviewed decision. | Categories, severity labels, and human triage criteria are TBD. |
| S-008 | Support requests | Requests from participants and case records | Trace requests to their source and avoid double-counting when a request becomes a case. | Qualifying requests, grouping, and reporting categories are TBD. |
| S-009 | Relationship status | Saved mentee selection and future authorized status transitions | Saved selections support Selected. Verified access to an approved profile supports Connected for the current assignment. It does not establish mutual commitment or a first meeting. | Evidence requirements, allowed transitions, and unknown-status handling are TBD. |
| S-010 | Response time | Approved request or contact events and recorded replies | Distinguish an unanswered request from a measured response. | Measured actors and events, clock, pauses, and exclusions are TBD. |
| S-011 | RLTV | TBD | Require an approved, reproducible specification and validation before instrumenting or reporting RLTV. | Name expansion, purpose, unit, formula, inputs, and appropriate use are TBD. |

The [transitional rollout](docs/FLOWS.md#transitional-mentor-directory-rollout) is historical. Keep unresolved reconciliation and emulator checks open.

## V3 security and maintenance

The operator confirmed V3 migration, security maintenance and production cutover complete, with Hosting and final rules verified. The notes and sequence below preserve earlier checkpoints. They do not identify the current production revision or reopen the cutover. Separate tool releases and further data retirement require their own evidence.

- V3 was live at `bb313bc`. The operator verified Firestore participant authorization. GitHub Hosting auto-deploy remains active for pushes to `main`.
- Local canonical invitation changes await verification and the [cutover gate](docs/FLOWS.md#invitation-cutover-gate). Keep the single original receipt and shared profile pending independent sign-off, protected recovery and separate retirement approval. The reverse projection remains inactive (zero documents).
- Keep the read-only maintenance login fallback as a separate local change.
- The operator reported 52/52 Angular tests, 67/67 Firestore tests and a successful production build after fallback removal. The initial bundle warning, Node 24 CI and browser verification remain open.
- T-021 archived mentor-view parity is verified for both views. For the historical pair, English and Hebrew reasons matched private intake, mentor disclosure and the historical projection. Both area lists matched the projection. For the second pair, the original V3 workbook SHA-256 matched archived intake provenance. The unique pair and rank on Matches row 2 identified four reasons and five areas per language (G2:H2 and K2:L2). All strings and their order matched both checksum-verified December 21 exports at 07:30 and 07:33 UTC. The December 23 inventory contains no values for a fresh comparison.
- The verified upgrade reported zero npm audit vulnerabilities. Track any new advisories that require incompatible upgrades or lack a compatible fix.

- T-021 / T-023 — [Recommendation lookup retirement](docs/FLOWS.md#recommendation-lookup-retirement) is prepared locally for exactly 71 records. The production fixture no longer creates lookups and retains exact historical cleanup checks. Emulator rehearsal, consumer confirmation, fresh backup, reviewed preview, separate approval and production verification remain open. Existing invitation and shared-profile holds remain in force.

### Maintenance sequence (historical)

T-021 — [Historical mentor projection](docs/FLOWS.md#historical-mentor-projection) retirement and create-only recovery are prepared locally. One forward record awaits isolated rehearsal, consumer and consent review, fresh backup and separate approval. The reverse collection is inactive (zero audited records) and remains blocked. Preserve other retirement holds.

1. Follow up on the initial bundle warning, clean Linux install, Node 24 CI and browser verification.
2. In progress — [offline reconciliation](docs/MIGRATION_PLAN.md#phase-3-retirement-evidence) confirms four retired roots and 75 alias occurrences. The December 23 audit found 71 root copies of each directional field and no populated mentee-view mismatches. The operator confirmed deployment `51b3de9` and manual production verification. The operator confirmed production removal of 142 legacy root fields (`reasons` and `matchedAreas` on 71 match documents) with `verified=true` and zero holds. Backup `backup-e2LFbJ` was used. All 3/3 focused emulator tests passed. The final Firestore rules were restored and verified. Zero holds applies only to [root details](docs/FLOWS.md#root-detail-retirement-and-recovery). Keep invitation receipts, historical shared profiles and recommendation lookups pending separate review. Preserve the parentless private reason linked to the verified pair.
3. Verify canonical V3 ownership across the app, importer, rules and scripts.
4. Verify importer compatibility and data integrity, preserving accounts, passwords, selections, assignments and invitation history.
5. Complete security and integration verification.
6. Synchronize project documentation and backlog after verification.
7. Resume the 15 approved Mentor Platform 2.0 features.
