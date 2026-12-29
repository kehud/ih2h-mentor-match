# Database schema and Excel V2 contract

Use the [V3 storage section](#v3-access-and-storage) for current paths. The [2.0 collection options](MENTOR_PLATFORM_2.md#proposed-storage-options-only) are unapproved and grant no client access.

The operator verified production Hosting and final rules after V3 cutover. The final V3 section takes precedence over earlier rollout and recovery material. The operator reports four legacy collections and 75 legacy fields removed. Historical inventories and commands do not establish current data or authorize another migration. See the [maintenance history](../BACKLOG.md#v3-security-and-maintenance).

See [System design](SYSTEM_DESIGN.md), [Business logic](BUSINESS_LOGIC.md), and [Flows](FLOWS.md).

## Historical Firestore ownership and access

The earlier release ran the additive compatibility schema. UID-based role profiles, private intake, unified invitation history, and the migration journal are live alongside the paths below. Current application dependencies remain in place until cutover.

| Path | Data and source of truth | Client boundary and trusted writers |
| --- | --- | --- |
| Firebase Auth | UID, account email, credentials, providers and token state | Auth owns identities and credentials. The admin tooling must preserve existing accounts and passwords. |
| `users/{uid}` | Role, email copy, optional mentor key, operator permission, login and portal events | Own-record reads, limited admin lists, and allowlisted self-timestamp writes. Trusted tools manage role and permission. |
| `mentees/{uid}` | Historical account profile, cohort, feedback count, and selection pointers | Retained for archive and retirement verification. Current client rules grant no access. |
| `adminMentors/{mentorKey}`, `mentorBindings/{mentorKey}` | Historical directory and reverse Auth UID binding | Retained for migration, audit and recovery. Current client rules grant neither collection access. |
| `matches/{matchId}` | Mentee UID, mentor key, rank, score, decision, generation timestamp, localized mentor snapshot, reasons and areas | Owner and admin reads. Trusted importer writes recommendations. Rules constrain selection, feedback, and eligible admin removal. |
| `mentorAssignments/{mentorKey}` | Current owner, assignment timestamp, private-job pointer, delivery summary and verified portal access marker | Participants can read only what rules permit for their assignment. Admins can list. Cross-document rules constrain writes. |
| `mentorSharedProfiles/{mentorKey}` | Approved fields for the exact assignment identity and timestamp | Bound mentor reads the approved snapshot for the current assignment. Operator can queue a name-only projection under the current workflow. |
| `mentorInvitations/{id}` | Original delivery evidence | Retained for guarded backfill, audit and recovery. The revised rules deny all client access. |
| `passwordResetSessions/{uid}` and completion records | Credential-reset replay and session revocation evidence | Trusted reset and setup-link tools only. Rules consume the evidence. |
| `mentors/{legacyId}` and retired fields | Historical status and reference data | No active client contract. Archive only after source and reference reconciliation. |

## Target schema and access contract

The target retains seven top-level business collections and two operational collections. The Firestore-only direct-read policy is approved. Document IDs, Auth UIDs, mentor keys, match IDs, assignment timestamps, and invitation IDs retain their existing identities.

| Path | Target fields and purpose |
| --- | --- |
| `users/{uid}` | Retain Auth-backed `email`, `role`, `mentorKey` for mentors, `canApproveInvitations`, and existing account and login/access timestamps. Mentees retain private `status`, `createdAt`, `firstSelectionAt`, optional `feedbackActionCount` and the optional `selection: { matchId, mentorKey }` lock. Trusted provisioning maintains the one-to-one UID and mentor-key mapping. |
| `menteeProfiles/{uid}` | Retain `uid`, names and `cohort`. Owner/admin operational fields and selection are stored only on the user record by the new release. |
| `mentorProfiles/{uid}` | Retain `uid`, `displayName` and applicable canonical cohort metadata. Store only shareable workbook profile fields. |
| `matches/{matchId}` | Retain `menteeUid`, `mentorUid`, `mentorKey`, `rank`, `matchScore`, `decision`, exact `generatedAt`, and recommendation snapshots and localized reasons/areas. Authorization and queries use `menteeUid`. Existing `menteeId` and obsolete `mentorId` values remain archived in place pending retirement. |
| `mentorAssignments/{mentorKey}` | Retain the existing key and `menteeUid`, `mentorUid`, `matchId`, exact `assignedAt`, invitation pointer and lifecycle evidence. Authoritative for active relationships and availability. Replace reverse-binding lookups with verification of the mentor UID, role and `users/{uid}.mentorKey`. |
| `privateIntake/{uid}` | Retain existing `uid`, role, cohort and `v2` provenance and fields. Retain `matchReasons/{matchId}` as its existing nested private data. Trusted import and publication only. |
| `invitations/{id}` | Use existing IDs. Preserve historical `kind`, `sourcePath`, `recipientUid`, `history` and `dispatchable: false`. For newly approved jobs store `kind`, `dispatchable: true`, `mentorKey`, `menteeUid`, `assignedAt`, `recipient`, `approvedBy`, `approvedAt`, `state`, optional `resendOf`, and existing worker delivery, retry, reservation and receipt fields. Canonical approvals and worker delivery use this path. Historical copies stay non-dispatchable. A trusted backfill adds `sentReceipt` with `state`, `mentorKey`, `menteeUid`, `assignedAt`, `recipient`, `invitedAt`, `sender` and `messageId`. The original typed history remains unchanged.
| `passwordResetSessions/{uid}` | Retain `resetId`, `authAfter` and existing `completed/{resetId}` replay receipts. Trusted reset tool writes, rules consume. |
| `architectureMigrationJournal/{planHash}` | Retain execution and recovery receipts with `planHash`, `backupHash`, `state` and `entries`. Trusted tooling only. |

### Direct profile reads and assignment disclosures

Canonical role profile documents contain only shareable workbook data. Counterpart reads check the document field allowlist and open the whole document. The shareable fields include names, cohort, languages, and localized biography, background, goals, interests and hobbies. The assigned mentor can see the mentee’s approved goals and cohort. The trusted local publisher checks the UID, V2 workbook hash and row, exact intake values, and the role’s standing workbook-audience policy before filling blank fields. Keep account metadata, raw intake, consent evidence and selection pointers outside these documents.

- **Historical recommendations.** The old `mentorProfiles/{mentorUid}/recommendationAccess/{menteeUid}` lookup stores a match ID. Current V3 rules do not consult it or grant profile access through it.
- **Assignments.** Rules resolve the opaque key from the mentor’s `users/{uid}.mentorKey`, read `mentorAssignments/{mentorKey}`, and verify both roles and UIDs. Only exact counterpart profile gets are allowed. `mentorAssignments/{mentorKey}/disclosures/{recipientUid}` holds `assignedAt`, `matchId`, `approvedAt` and optional consented `email`, `phone`, `matchReasonsEn` and `matchReasonsHe`. Read access checks the recipient, assignment instance, and owned selected match. Keep contact absent before assignment and reasons specific to their intended recipient.
- **Selection and feedback.** The client and rules use `users/{menteeUid}.selection: { matchId, mentorKey }` for the uniqueness lock. A selection sets the lock, creates the assignment, and marks its owned match selected in one transaction. Admin clear removes the lock and assignment and restores the same match to pending. The initial selection sets `users.firstSelectionAt` from the assignment’s server timestamp. Clear and reselection preserve it. Mentee feedback atomically changes the match decision and increments `users.feedbackActionCount` up to five while unselected.

### Compatibility and retirement

- The four removed roots and two match aliases are recorded in the [retirement evidence](MIGRATION_PLAN.md#phase-3-retirement-evidence). V3 imports use canonical UIDs. V1 and historical migration readers do not establish present ownership.
- Preserve original invitation receipts, both historical projection scopes and exact recipient disclosures. Their consumers and retirement conditions differ.

- Keep mentor keys on active references, recommendation snapshots, assignment lifecycle summaries, first-event timestamps, and private history. Each has an active access, display, or historical purpose. See the [cutover sequence](FLOWS.md#approved-cutover-plan).

## Excel V2 contract

Source workbook `~/Downloads/cohort_t_matches_v2.xlsx`. Header names and order below are exact. Required **headers** are all listed fields. Cell requirements are separate. Use the separate V2 command for this contract. The V1 importer can preview the legacy contract. Live writes are disabled during migration.

### Mentees (15 columns, 10 workbook rows)

| Position | Header | Type |
| --- | --- | --- |
| 1 | `menteeEmail` | Required email text |
| 2 | `menteeName` | Optional text |
| 3 | `cohort` | Optional text |
| 4 | `menteePhone` | Optional phone text |
| 5–6 | `menteeBioEn`, `menteeBioHe` | Optional localized text |
| 7–8 | `menteeProfessionalBackgroundEn`, `menteeProfessionalBackgroundHe` | Optional localized text |
| 9–10 | `menteeGoalsEn`, `menteeGoalsHe` | Optional localized text |
| 11–12 | `menteeInterestsEn`, `menteeInterestsHe` | Optional JSON arrays of strings |
| 13–14 | `menteeHobbiesEn`, `menteeHobbiesHe` | Optional JSON arrays of strings |
| 15 | `menteeLanguages` | Optional JSON array of strings |

### Mentors (13 columns, 16 workbook rows)

| Position | Header | Type |
| --- | --- | --- |
| 1 | `mentorEmail` | Required email text |
| 2 | `mentorName` | Optional text |
| 3 | `mentorPhone` | Optional phone text |
| 4–5 | `mentorBioEn`, `mentorBioHe` | Optional localized text |
| 6–7 | `mentorProfessionalBackgroundEn`, `mentorProfessionalBackgroundHe` | Optional localized text |
| 8–9 | `mentorInterestsEn`, `mentorInterestsHe` | Optional JSON arrays of strings |
| 10–11 | `mentorHobbiesEn`, `mentorHobbiesHe` | Optional JSON arrays of strings |
| 12 | `mentorLanguages` | Optional JSON array of strings |
| 13 | `isActive` | Excel Boolean when present. Blank preserves the stored value and does not activate a new record. |

### Matches (11 columns, 47 workbook rows)

| Position | Header | Type |
| --- | --- | --- |
| 1 | `menteeEmail` | Required email text referencing Mentees |
| 2 | `mentorEmail` | Required email text referencing Mentors |
| 3 | `rank` | Required Excel integer from 1 to 5 |
| 4 | `matchScore` | Required Excel number from 0 to 100. Preserve source precision. |
| 5–6 | `menteeReasonsEn`, `menteeReasonsHe` | JSON arrays of strings for the mentee-facing recommendation |
| 7–8 | `mentorReasonsEn`, `mentorReasonsHe` | JSON arrays of strings for the mentor-facing recommendation. This workbook includes paired empty arrays. |
| 9–10 | `matchedAreasEn`, `matchedAreasHe` | JSON arrays of strings |
| 11 | `generatedAt` | Required typed Excel date-time. Validate the cell using the workbook date system. For existing matches, retain the exact Firestore timestamp. A verified time basis is required only before any separately approved new-match import. |

### Validation and merge semantics

- Ignore entirely empty rows and only completely empty trailing columns. Treat cells with no value or whitespace-only text as empty. A nonblank header or value anywhere in a trailing column, including `false` or `0`, requires validation. The inspected Mentees and Mentors sheets have one physically present but completely empty trailing column each.
- Validate exact sheet and header names, duplicate headers, nonblank extra columns, unique normalized emails within each profile sheet, valid cross-sheet references, one row per mentee/mentor pair, and one pair per mentee/rank. Reject conflicting case-normalized identities and report ambiguous Firebase UID mappings.
- Array cells contain JSON text with nonblank string items. Accept `[]` as a valid empty list. For enrichment, blank cells and empty arrays do not erase populated profile or match fields. Treat localized values independently and leave the other language untouched. Reject invalid supplied data and do not silently substitute a default.
- Use one normalized email per person to join the workbook, then resolve a stable Auth UID or existing mentor key before writing. Preserve phone text and validate sharing separately. V2 has no `decision` or match ID column. A retained pair keeps its decision, ID, existing generation timestamp and mentor snapshot. New pairs start pending under a deterministic ID and require an explicit verified time offset.
- The observed workbook has unique profile emails, no missing joins, no duplicate pairs or ranks, and numeric ranks and scores. Score range is 68.55–87.45.


### V2 import targets

- `users/{uid}` holds the role and canonical Auth-backed email. `mentorProfiles/{uid}` and `menteeProfiles/{uid}` fill missing names and applicable cohort metadata. `mentees/{uid}`, `adminMentors/{mentorKey}`, and `mentorBindings/{mentorKey}` retain the fields current readers require. Cohort conflicts block the import.
- Phone, biography, professional background, goals, interests, hobbies, languages and mentor activity hints fill missing private `privateIntake/{uid}.v2.fields` entries. Invitation and activation state stay unchanged. A new match uses only the mentor display name from profile data. Workbook profile text requires separate publication approval.
- Mentor-facing match reasons fill missing languages under `privateIntake/{mentorUid}/matchReasons/{matchId}`. Trusted tooling alone can read these records. The public-to-owner match document keeps only mentee-facing recommendation reasons and areas. Existing approved shared profiles stay unchanged.
- For a mentee with any current selection marker, selected match decision or assignment, keep the entire recommendation set unchanged. Only matched pairs in that set can receive missing private mentor reasons. For an unselected mentee with input recommendations, the sheet defines the replacement set. Retained pairs may receive rank, score, nonempty mentee-facing reasons and areas, and UID references. IDs, decisions, generation timestamps, and other stored fields survive. A profile-only row never removes recommendations.


### Transitional mentor directory and invitation gate

The admin dashboard reads mentor email from `users/{mentorUid}.email` and display names from exact `mentorProfiles/{mentorUid}` reads. Admins can read complete mentor user documents under the same role-based policy used for mentees. Participants can read their own user document. Counterpart contact still requires the existing assignment-scoped disclosure. Invitation rules validate the recipient against the mentor user and the assignment key. V2 import provisions canonical mentor records. Preserve old directory and binding records for compatibility and recovery.


## V3 access and storage

- `matches/{matchId}` stores the pair, ranking, score, timestamp, decision and safe recommendation snapshot. New directional details are stored only at `matches/{matchId}/menteeView/details` or `mentorView/details`, with optional localized string arrays `reasonsEn`, `reasonsHe`, `matchedAreasEn` and `matchedAreasHe`.
- `mentorAssignments/{mentorKey}` retains existing identity and delivery fields. V3 adds `accessState` (`approved` or `revoked`), `accessChangedAt`, `accessChangedBy`, and `accessFor` containing `menteeUid`, `mentorUid`, `matchId` and exact `assignedAt`. Absence is pending. Approval is bound to that exact assignment.
- `menteeProfiles` and `mentorProfiles` include approved person-level `email` and `phone`. An assigned counterpart can read the full allowlisted document only after approval. Recommendation lookups grant zero full-profile access. Historical recipient disclosures can still supply pair-specific contact.
- Raw intake stays trusted-only. Audit any remaining historical projections and aliases separately. V3 imports keep directional content off the match root.

### Remaining V3 dependencies

The last audited inventory contained one historical mentor-facing projection and no reverse projections. `menteeSharedMentorProfiles` is inactive and remains blocked. The [dedicated retirement procedure](FLOWS.md#historical-mentor-projection) compares only the exact approved pair, canonical profile, mentor view and recipient disclosure. It never rewrites those sources or transfers consent. Preserve the original typed archive and historical readers.

- Production retirement removed both legacy fields from 71 match roots. See the [retirement record](MIGRATION_PLAN.md#directional-field-retirement-status). The deployed mentee and admin readers discard root `reasons` and `matchedAreas` before caching or displaying a match. Both use only `menteeView/details` for directional content. A missing document or language yields empty arrays. Read failures still propagate. The mentor portal continues to use `mentorView/details`. Historical migration and recovery comparisons remain available. The [root-details scope](FLOWS.md#root-detail-retirement-and-recovery) can retire or restore only the two root fields. Neither operation changes view ownership or access rules.
- `production-test-pair.mjs` omits root detail maps and recommendation lookups on creation and retries. It accepts the old pair of empty maps and may clean up an existing lookup only at the exact fixture path with the exact match ID and no extra fields or children. External-reference checks still include historical invitations and shared projections. The historical cutover remains emulator-only.
- Admin match removal deletes only the root. Clearing an assignment deletes its root. Child views and disclosures can survive. Before reusing a match ID, review surviving details against the original pair. The V3 importer checks proposed fields and fills missing values. It does not establish provenance of every pre-existing descendant.
- Approval checks `users.selection`. Subsequent `approvedPair` reads check role ownership, approval and the selected match without rechecking that lock. Review any drift between these records before relying on the approval. The dashboard can also fall back to the user lock when an assignment lacks a match ID.
- Selection code and rules tolerate a missing mentor UID on a historical recommendation. Such an assignment cannot establish an approved V3 pair. Treat missing ownership as a hold.
- Rules and the worker authorize resends using the previous canonical sent job or a verified historical receipt. Only dispatchable jobs can be claimed or reconciled. Complete the [cutover gate](FLOWS.md#invitation-cutover-gate) before release.
- Portals and V3 imports use canonical profiles, audience views, assignments and disclosures. Historical projection publication and workbook parity mode are emulator-only. Preserve original evidence until deployed consumers, parity, consent and recovery are verified.

The [Excel V3 contract](EXCEL_V3.md) supersedes the historical V2 worksheet contract for production imports.
