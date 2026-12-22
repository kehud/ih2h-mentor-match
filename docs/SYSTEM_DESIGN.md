# MentorMatch system design

The V3 candidate section at the end describes the current local implementation. Earlier sections retain rollout and recovery context.

This is the living architecture reference for the Database Architecture & Migration initiative in [ROADMAP.md](../ROADMAP.md) and [BACKLOG.md](../BACKLOG.md). It distinguishes deployed behavior from the approved target direction. The [Database schema](DATABASE_SCHEMA.md) defines the approved final paths and access contract. Production data and rules are at the additive compatibility stage. See [Business logic](BUSINESS_LOGIC.md) for invariants and [Flows](FLOWS.md) for the migration runbook.

## Current architecture

- Angular serves the mentee, mentor, and admin experiences. Firebase Auth supplies account identity and credentials. Firestore supplies application roles, profiles, recommendations, assignments, and delivery state.
- Mentees use Auth UID-based profiles. Mentor directory and assignment documents use an opaque mentor key. Mentor Auth UIDs are linked through a role record and a reverse binding.
- The legacy V1 live importer reads ranked recommendation rows, derives mentor keys from normalized emails and a secret, and replaces each affected mentee's match set. Live V1 writes are disabled during migration. Its isolated import skips selected, assigned, or UID-based records transactionally. It also keeps mentor-facing intake separate by never importing it as a shareable mentee profile.
- Relationships and the participant pages use assignment evidence for invitation and portal activity. The localhost admin interface queues approved jobs. The local Gmail worker handles provisioning, secure password setup links, delivery attempts, resends, and reconciliation. Hosting and Firestore rules are released separately from changes to the worker.

The V2 importer writes canonical match ownership, role profiles and user metadata. It retains existing legacy fields and checks legacy match aliases during import to preserve established document IDs. It uses guarded replacement for unselected mentees and leaves selected match sets intact. Operational verification remains pending.

The compatibility app reads role profiles where authorized, retains legacy recommendation queries, and treats active assignment records as the relationship authority in both portals and admin. Optional bilingual counterpart fields come from approved assignment projections.

## Approved target

Retain seven business collections: `users`, `menteeProfiles`, `mentorProfiles`, `matches`, `mentorAssignments`, `privateIntake`, and `invitations`. Retain `passwordResetSessions` and `architectureMigrationJournal` for operations and recovery. Preserve Auth accounts, credentials, document identities, ranking, assignments, and historical evidence.

Rules authorize direct canonical profile reads by verified recommendation or active assignment. Trusted local publication keeps consented contact and directional reasons in assignment-scoped recipient disclosures. Both legacy shared-profile readers remain available during overlap. UID-based enrichment works for assigned and unassigned profiles using the verified V2 workbook and standing audience approval, with one explicit confirmation per reviewed batch. Recommendations remain available to their owning mentee. Private intake and unpublished reasons stay behind trusted access. The [cutover plan](FLOWS.md#approved-cutover-plan) sequences the reader, writer, and rule changes before retirement.

## Migration status

The production journal records the additive migration as applied on 4 December 2026 at 17:14 Israel time (213 entries). The Firestore rules released at 17:18 match the repository. The 6 December read-only audit verified 70/70 match owner UID pairs, 7/7 active assignments against their selected matches and pointers, and 32/32 mentor bindings against role records. The audit did not verify the Hosting bundle. Final cutover and retirement remain pending.

The live audit found 49 user records, 15 mentees and 15 canonical mentee profiles, 32 canonical mentor profiles and 32 directory entries, 70 matches, 7 assignments, 32 bindings, 1 mentor-facing shared projection, 1 legacy invitation job and 1 unified history record. No mentee-facing shared projection or password-reset session was present. Private intake held 27 parent records and 1 nested reason record. The nine legacy `mentors` documents remained present.


### Canonical mentee ownership release

The application, rules and current trusted workflows use Auth UID in `matches.menteeUid`, `users.selection` as the selection lock, and `mentorAssignments` for active relationship evidence. Name and cohort come from `menteeProfiles`. Owner/admin account metadata and the feedback counter live on `users`. Historical mentee fields remain in place for audit and rollback. See the [metadata backfill and rollout](MIGRATION_PLAN.md#canonical-mentee-ownership-release).


The directory uses canonical profile names and admin-only reads of mentor user records for account email. Admins receive the whole mentor user document under the approved role policy. Participants still use the assignment disclosure boundary for counterpart contact. Invitation authorization and dispatch use the canonical mentor UID, role, key and email. The V2 importer is the trusted provisioning path.


## V3 matching candidate

Import provisions identities and safe recommendation snapshots. Participant detail views are exact Firestore documents with independent access rules. The mentee sees their recommendation and its reasons before selection. An administrator explicitly approves the exact selected pair before either participant can see their counterpart's canonical profile. The mentor gets only the approved assignment's mentor view. Revocation, clearing or changing the assignment instance closes counterpart access. Invitation delivery and connection evidence are independent of access approval. No composite indexes are needed for the existing owner query or the exact detail gets.
