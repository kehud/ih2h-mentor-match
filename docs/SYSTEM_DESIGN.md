# MentorMatch system design

This is the living architecture reference for the Database Architecture & Migration initiative in [ROADMAP.md](../ROADMAP.md) and [BACKLOG.md](../BACKLOG.md). It distinguishes deployed behavior from the approved target direction. The [Database schema](DATABASE_SCHEMA.md) defines the additive target paths and access contract. Transitional security rules and app compatibility are implemented in the repository. Verification, deployment, and removal of legacy keys remain pending. See [Business logic](BUSINESS_LOGIC.md) for invariants and [Flows](FLOWS.md) for the migration runbook.

## Current architecture

- Angular serves the mentee, mentor, and admin experiences. Firebase Auth supplies account identity and credentials. Firestore supplies application roles, profiles, recommendations, assignments, and delivery state.
- Mentees use Auth UID-based profiles. Mentor directory and assignment documents use an opaque mentor key. Mentor Auth UIDs are linked through a role record and a reverse binding.
- The legacy V1 live importer reads ranked recommendation rows, derives mentor keys from normalized emails and a secret, and replaces each affected mentee's match set. Live V1 writes are disabled during migration. Its isolated import skips selected, assigned, or UID-based records transactionally. It also keeps mentor-facing intake separate by never importing it as a shareable mentee profile.
- Relationships and the participant pages use assignment evidence for invitation and portal activity. The localhost admin interface queues approved jobs. The local Gmail worker handles provisioning, secure password setup links, delivery attempts, resends, and reconciliation. Hosting and Firestore rules are released separately from changes to the worker.

The separate V2 importer is implemented with additive UID and legacy compatibility writes. It uses guarded replacement for unselected mentees and leaves selected match sets intact. Operational verification remains pending.

The compatibility app reads role profiles where authorized, retains legacy recommendation queries, and treats active assignment records as the relationship authority in both portals and admin. Optional bilingual counterpart fields come from approved assignment projections.

## Approved target

- Use symmetric Auth UID-based mentor and mentee profiles. Resolve aliases and conflicts explicitly. Each user has one canonical email for authentication and authorized contact. Sharing an email is an access decision and does not create a second editable address.
- Keep private intake separate from participant profiles and assignment-scoped approved views. Import can capture reviewed profile source fields without implicitly publishing them. Neither raw intake nor private recommendation explanations become participant-visible through the workbook.
- Make the assignment the source of truth for the current relationship. Retain legacy selection and invitation summary projections through the compatibility window. Keep private delivery history and restrict participant reads to the permitted relationship summary.
- Use the three-sheet V2 contract for enrichment. Start with cohort ט. Preserve other cohorts, current matches, rank, score, selections, and history. Retire legacy fields only after consumers and references are reconciled.
- After schema and invitation contracts stabilize, implement the local invitation backend under T-022. Reuse the existing operator authorization, Gmail delivery, and secure password setup flow. Keep secrets and Gmail tokens in private local storage. This design does not authorize a cloud delivery service or a production cutover.

## Read-only inventory, 4 December 2026

A live read of `mentor-mentee-mvp` returned 18 Auth accounts and 18 user records, 16 mentees, 70 matches, 32 mentor directory records, 9 legacy mentor records, 6 assignments, 1 mentor binding, 1 shared profile, 1 invitation, and 0 reset session documents. The Auth count and Firestore snapshot were collected separately. Reconcile identities again immediately before any migration.

| Cohort ט workbook comparison | Result |
| --- | --- |
| Mentee rows | 10. All match live Auth and mentee profiles. All 10 already have cohort ט. |
| Mentor rows | 16. All match live directory records. No Auth account was found for those exact normalized emails. |
| Match rows | 47. All resolve to live pairs. No rank or score differences were observed. |
| Existing selections among workbook mentees | 2. Both selected pairs are present in the workbook. Their existing match IDs and selected decisions must remain intact. |

The inventory is aggregate-only. No production data or credentials belong in these design documents. The local recovery backup and planner have been run with read-only Firebase access. See the [migration plan](MIGRATION_PLAN.md) for roster scope, execution gates, and rollback verification. See [commands and limitations](FLOWS.md#local-backup-and-dry-run-commands).
