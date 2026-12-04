# Business logic

See [System design](SYSTEM_DESIGN.md), [Database schema and Excel V2](DATABASE_SCHEMA.md), and [Flows](FLOWS.md).

## Identity and disclosure

- Firebase Auth UID is the permanent user identity. Workbook email is a lookup key. Trim and lowercase for matching. Do not merge accounts through Gmail plus-address or dot heuristics. Preserve existing credentials, providers, UIDs, roles, and mentor bindings. Report incompatible or ambiguous matches for review.
- Use the same canonical Auth-backed email for sign-in and contact when the participant has authorized sharing. The existence of a login email is no authorization to disclose it. An invitation job keeps its historical recipient even if the account address later changes.
- Private intake and role-targeted reasons are distinct from a shared profile. Access to a recommendation does not imply permission to disclose its text to the other participant. Only approved fields for the current assignment may feed the participant view. The trusted publisher confirms the reviewed projection and recorded consent reference before writing. Hide missing fields and revoke access on assignment removal or replacement.
- An admin role and explicit Boolean invitation permission are both required to approve a job. The current localhost visibility check is a UI restriction. Firestore rules enforce the privileged action and assignment invariants independently. Unified invitation history allows exact reads under the same operator check and takes writes only from trusted tooling.

## Selection and lifecycle

- One current selection per mentee and one current mentee per mentor. The app writes the match decision, legacy profile locks, and exclusive assignment together. The assignment is canonical for the active relationship and its lifecycle. Current assignment data takes precedence over conflicting compatibility pointers in displayed relationships. Legacy selection markers reserve the mentor in admin availability until reconciliation. They do not create a verified relationship or grant invitation or portal access. Repair discrepancies before cutover. Preserve transactional uniqueness during overlap.
- Current relationship precedence is Connected, Invited, Pending Invitation, then Selected. Connected needs verified mentor portal access for the same mentee and exact assignment timestamp. Invited needs successful delivery evidence. Pending Invitation reflects a queued job. A saved selection without that evidence remains Selected.
- Initial invitations and resends are distinct approved jobs. Revalidate the assignment, recipient, operator and connection at approval and dispatch. A connected mentor cannot be resent an invitation. A fresh setup link does not reset a password on its own. Ambiguous delivery requires reconciliation before retry. The seven-day flag is a follow-up cue based on lack of verified portal connection and says nothing about link expiration or personal wellbeing.

## Enrichment and preservation

- Workbook enrichment in the first migration pass is cohort ט only. Verified identities and live profiles migrate across cohorts. Match existing records by exact normalized email plus verified existing identity. Use the workbook to enrich permitted missing fields. Preserve existing nonempty values, and send conflicting values for review. An absent language, blank cell, or empty list cannot clear stored content.
- Workbook membership or an inactive mentor marker cannot change a live relationship, account access, or invitation on its own. Preserve existing match IDs, exact scores, ranks, decisions, selection time, assignment time, first events, and delivery history. New match creation, account provisioning, cohort reassignment, and removals require separately reviewed operations.
- Use the separately confirmed executor for additive migration writes. V1 live writes are disabled during migration. Its isolated replacement protects current selections, assignments and UID-based records.

- The V2 importer validates all sheets and identities before provisioning. Its Firestore transaction rechecks selection, assignment and match ownership before replacing any set. Selection evidence freezes the full set. Profile enrichment and missing private mentor reasons can still apply.
