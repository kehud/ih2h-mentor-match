# Business logic

The V3 candidate section at the end describes the current local implementation. Earlier sections retain rollout and recovery context.

See [System design](SYSTEM_DESIGN.md), [Database schema and Excel V2](DATABASE_SCHEMA.md), and [Flows](FLOWS.md).

## Identity and disclosure

- Firebase Auth UID is the permanent user identity. Workbook email is a lookup key. Trim and lowercase for matching. Do not merge accounts through Gmail plus-address or dot heuristics. Preserve existing credentials, providers, UIDs, roles, and mentor bindings. Report incompatible or ambiguous matches for review.
- Use the same canonical Auth-backed email for sign-in and contact when the participant has authorized sharing. The existence of a login email is no authorization to disclose it. An invitation job keeps its historical recipient even if the account address later changes.
- Private intake and role-targeted reasons are distinct from a shared profile. Access to a recommendation does not imply permission to disclose its text to the other participant. Restricted fields may feed only the approved recipient’s current-assignment view. The trusted publisher confirms the reviewed projection and recorded consent reference before writing. The standing policy covers verified V2 fields for the role’s canonical audience and verified contact for the current assignee only. Preview and confirmation bind the exact values and audience. Legacy or pair-specific publication outside the V2 policy keeps its consent reference. Existing names, nonblank values, match snapshots and assignment data are preserved. Hide missing fields and revoke access on assignment removal or replacement.
- An admin role and explicit Boolean invitation permission are both required to approve a job. The current localhost visibility check is a UI restriction. Firestore rules enforce the privileged action and assignment invariants independently. Unified invitation history allows exact reads under the same operator check and takes writes only from trusted tooling.

## Selection and lifecycle

- One current selection per mentee and one current mentee per mentor. The app writes the match decision, `users.selection`, legacy profile pointers, and exclusive assignment together. Admin clear removes both locks, releases the assignment, and restores the match to pending in one transaction. The assignment is canonical for the active relationship and its lifecycle. Current assignment data takes precedence over conflicting compatibility pointers in displayed relationships. Legacy selection markers reserve the mentor in admin availability until reconciliation. They do not create a verified relationship or grant invitation or portal access. Repair discrepancies before cutover. Preserve transactional uniqueness during overlap.
- Current relationship precedence is Connected, Invited, Pending Invitation, then Selected. Connected needs verified mentor portal access for the same mentee and exact assignment timestamp. Invited needs successful delivery evidence. Pending Invitation reflects a queued job. A saved selection without that evidence remains Selected.
- Initial invitations and resends are distinct approved jobs in `invitations`. Approval, assignment pointer and any transitional name-only sharing record commit together. The canonical worker blocks pending or in-flight legacy work before claiming or dispatching. Revalidate the assignment, recipient, operator and connection at approval and dispatch. A connected mentor cannot be resent an invitation. A fresh setup link does not reset a password on its own. Ambiguous delivery requires reconciliation before retry. The seven-day flag is a follow-up cue based on lack of verified portal connection and says nothing about link expiration or personal wellbeing.

## Final access and ownership

At cutover, `mentorAssignments` remains the pairing authority. The `users.selection` lock, legacy selection pointers, selected match, and assignment must agree in the same commit. Recommendations are readable by their owning mentee independently of assignment. The counterpart projection is available only for the exact current assignment, with field-level approval and checks for caller role, both UIDs, mentor key, and assignment timestamp. Canonical profile documents hold only shareable workbook fields. Counterparts read those documents directly under recommendation or assignment rules. Consented contact and directional reasons live in recipient-specific assignment disclosures. Recommendation snapshots exclude contact details and mentor-facing rationale. Direction-specific approved reasons require the current selected match ID. Raw intake and unpublished rationale stay isolated. The invitation worker uses current assignment evidence and preserves historical delivery and resend ancestry.

## Enrichment and preservation

- Workbook enrichment in the first migration pass is cohort ט only. Verified identities and live profiles migrate across cohorts. Match existing records by exact normalized email plus verified existing identity. Use the workbook to enrich permitted missing fields. Preserve existing nonempty values, and send conflicting values for review. An absent language, blank cell, or empty list cannot clear stored content.
- Workbook membership or an inactive mentor marker cannot change a live relationship, account access, or invitation on its own. Preserve existing match IDs, exact scores, ranks, decisions, selection time, assignment time, first events, and delivery history. New match creation, account provisioning, cohort reassignment, and removals require separately reviewed operations.
- Use the separately confirmed executor for additive migration writes. V1 live writes are disabled during migration. Its isolated replacement protects current selections, assignments and UID-based records.

- The V2 importer validates all sheets and identities before provisioning. Its Firestore transaction rechecks selection, assignment and match ownership before replacing any set. Selection evidence freezes the full set. Profile enrichment and missing private mentor reasons can still apply.


### Canonical mentee state

Use `matches.menteeUid` to establish ownership. The user’s selection lock, selected match and active mentor assignment change atomically. Current selection time comes from the assignment and rank from the selected match. The private user record retains the original first-selection timestamp when an admin clears a selection. Mentee feedback remains limited to five actions before selection through an atomic match decision and user counter update. Existing passed recommendations, access boundaries and invitation evidence retain their prior behavior.


Mentor invitations require a trusted, provisioned Auth UID before approval. The approval rules check the assignment UID, mentor role and key, canonical recipient email and current selection. The worker verifies the matching Auth account and exact selected match before sending. Missing or conflicting identities are held for reconciliation. Dispatch does not provision accounts.


## V3 approval boundary

Selection reserves the mentor and records the existing atomic lock. It leaves profile access pending. An admin grants or revokes access independently of invitation approval and delivery. Firestore binds approval to both UIDs, match ID and assignment timestamp, and rechecks the selected match. Invitation recipients and resend evidence still use the existing verified recipient and delivery workflow. Existing invitation receipts do not automatically grant V3 access.
