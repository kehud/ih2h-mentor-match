# Database schema and Excel V2 contract

See [System design](SYSTEM_DESIGN.md), [Business logic](BUSINESS_LOGIC.md), and [Flows](FLOWS.md).

## Current Firestore ownership and access

| Path | Data and source of truth | Client boundary and trusted writers |
| --- | --- | --- |
| Firebase Auth | UID, account email, credentials, providers and token state | Auth owns identities and credentials. The admin tooling must preserve existing accounts and passwords. |
| `users/{uid}` | Role, email copy, optional mentor key, operator permission, login and portal events | Own-record reads, limited admin lists, and allowlisted self-timestamp writes. Trusted tools manage role and permission. |
| `mentees/{uid}` | Account profile, cohort, feedback count, and existing selection pointers | Owner and admin reads. Selection and feedback writes follow existing transaction and rules checks. |
| `adminMentors/{mentorKey}`, `mentorBindings/{mentorKey}` | Private directory and reverse Auth UID binding | Directory reads are admin-only. Binding is rule-internal. Trusted import or provisioning writes both. |
| `matches/{matchId}` | Mentee UID, mentor key, rank, score, decision, generation timestamp, localized mentor snapshot, reasons and areas | Owner and admin reads. Trusted importer writes recommendations. Rules constrain selection, feedback, and eligible admin removal. |
| `mentorAssignments/{mentorKey}` | Current owner, assignment timestamp, private-job pointer, delivery summary and verified portal access marker | Participants can read only what rules permit for their assignment. Admins can list. Cross-document rules constrain writes. |
| `mentorSharedProfiles/{mentorKey}` | Approved fields for the exact assignment identity and timestamp | Bound mentor reads the approved snapshot for the current assignment. Operator can queue a name-only projection under the current workflow. |
| `mentorInvitations/{id}` | Private assignment-specific approval, recipient, attempts, delivery state and timestamps | Authorized operators can queue and read permitted jobs. Local trusted worker records delivery. Participant clients cannot read jobs. |
| `passwordResetSessions/{uid}` and completion records | Credential-reset replay and session revocation evidence | Trusted reset and setup-link tools only. Rules consume the evidence. |
| `mentors/{legacyId}` and retired fields | Historical status and reference data | No active client contract. Archive only after source and reference reconciliation. |

## Target schema and access contract

These paths define the additive target. Current deployment keeps the compatibility paths and rules above. The transitional rules below grant specific client access. Unlisted paths remain denied.

| Path | Authority and reference fields | Target access |
| --- | --- | --- |
| `users/{uid}` | Auth UID, role, canonical Auth-backed email, trusted operator permission, existing access markers and mentor key. Contact uses the same canonical email when authorized. | Keep own-record and existing admin reads. Only trusted provisioning changes role, email binding or operator permission. Retain existing allowlisted timestamp writes. |
| `mentorProfiles/{uid}`, `menteeProfiles/{uid}` | Symmetric role profiles keyed by Auth UID, with `uid` matching the path. Role-owned profile data and verified cohort metadata. | Owner and authorized admin reads. Trusted writes during migration. Counterpart access goes through authorized projections. |
| `privateIntake/{uid}` | Role and UID with separately scoped private source data, including V2 candidate fields and workbook provenance. | Deny participant access. Restrict reads and writes to the trusted intake workflow and authorized staff. Publishing requires separate review. |
| `matches/{matchId}` | Preserve ID, score, rank, decision, snapshots and exact `generatedAt`. Add `menteeUid` and `mentorUid` alongside compatibility fields. | Retain existing mentee-owner and admin access and constrained selection writes. Mentor-facing reasons and areas require an approved assignment projection. |
| `mentorAssignments/{mentorKey}` | Authoritative active pairing and lifecycle evidence. Retain `menteeUid`, exact `assignedAt` and legacy key. Add `mentorUid` and selected `matchId`. | Participant reads must match the active pairing. Keep existing admin permissions and cross-document selection constraints. |
| `mentorSharedProfiles/{mentorKey}` | Allowlisted approved view bound to `mentorUid`, `menteeUid` and `assignedAt`. Optional authorized contact access uses the same canonical email. | A mentor read requires the UID binding and matching current assignment. Removal or reassignment revokes the previous view. Only the trusted projection workflow and existing authorized operators can publish. |
| `menteeSharedMentorProfiles/{mentorKey}` | Optional approved mentor-side view for My Mentor. Uses the shared profile allowlist and requires `mentorUid`, `menteeUid`, `assignedAt`, and `approvedAt`. | Trusted publication only. Exact get by the current assigned mentee or admin, with assignment and reverse binding verification for participant reads. |
| `mentorBindings/{mentorKey}` | Rule-internal reverse lookup by `uid`, consistent with the mentor role record. | Deny direct participant access. Trusted writes with role and uniqueness checks. |
| `invitations/{id}` | Unified private invitation and delivery evidence. Copy existing jobs under their original ID with kind, source path, verified `recipientUid` when known, and exact typed history serialized as JSON text, including recipient snapshot and assignment instance. Verified dispatch records store the actual recipient Auth UID, independently of the provisioning reservation. | No participant reads. Authorized operators require admin role and `canApproveInvitations === true`. The trusted local worker owns delivery and retry updates. Historical copies cannot dispatch. Participants use assignment lifecycle evidence. |
| `passwordResetSessions/{uid}` and completion records | Existing password setup and reset safeguards. | Preserve the current backend-only and rule-internal contract. |

### Transitional client rules

- Match queries and compatibility writes remain keyed by `menteeId` and `mentorKey`. New selections also save `matchId` and the verified `mentorUid` when present on the recommendation. The selection rules verify the match owner, exact match ID and existing reverse binding. Existing assignment documents may omit the additive fields.
- A mentee can query `mentorAssignments` only with their own `menteeUid`. The assignment drives My Mentor and the admin Relationships tab. The legacy profile pointers remain transactional selection locks and support old consumers. Rows with legacy selection evidence but no active assignment can still appear in Mentees progress.
- UID role profiles support exact document reads for the matching Auth UID and app role or for an admin. The stored UID must match the path. Collection lists and client writes are denied during the overlap. Existing admin lists continue on the legacy paths.
- A mentor still needs the trusted role and reverse binding. On migrated assignments, an optional `mentorUid` must agree with the bound Auth UID for mentor reads and portal timestamp updates. Shared profiles must still match the current mentee and exact assignment timestamp. When present, their UID also matches the assignment. Assignment removal or replacement revokes access to both approved views. Approved views support independent English and Hebrew section values with legacy language fallbacks. They supply contact details only when present, valid, and tied to the assignment. Neither portal uses role-profile or intake contact as a fallback.
- `privateIntake` and `architectureMigrationJournal` and their descendants are backend-only. Authorized staff work through trusted tooling. Unified `invitations` allows exact-document reads to admins with Boolean invitation permission. Unified history has no client writes or lists. Existing approvals still use `mentorInvitations` and the guarded assignment transaction.
- Keep the opaque assignment document keys and legacy fields until consumers and rules are switched together. Removing those fields or moving match queries to `menteeUid` requires a separately verified cutover.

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
