# Operational flows and migration runbook

See [System design](SYSTEM_DESIGN.md), [Database schema](DATABASE_SCHEMA.md), and [Business logic](BUSINESS_LOGIC.md). This runbook covers read-only recovery and the separately gated migration executor. The executor has not been run.

## Current and target flows

1. **Current selection.** Auth signs in the mentee. The app loads the owned ranked matches and checks availability. Selection writes the chosen match, legacy mentee pointers, and assignment atomically. New assignments include the exact match ID and a verified mentor UID when available. My Mentor uses an owned assignment query for the selected match and lifecycle summary. The top-three recommendation view still filters availability before slicing.
2. **Current invitation and portal.** A permitted localhost operator confirms the invitation for the current assignment. Firestore validates the linked records. The local worker provisions or reuses the matching Auth identity, generates a setup link, records the dispatch attempt, and sends via Gmail. My Mentee reads only the current approved profile through the matching Auth binding.
3. **Target workbook enrichment.** Parse all three sheets and validate the entire workbook before proposing writes. Join normalized emails to Auth and existing mentor directory keys. Compare each recommendation against the stable live match ID. Preview additive field changes and approved sharing projections separately from private intake changes. Defer other cohorts.
4. **Subsequent local backend.** After the migrated schemas and invitation contract are stable, move the local invitation interface to the separately planned backend. Keep the existing delivery protocol, secure link handling, and reconciliation throughout the transition.

## Migration stages

| Stage | Work and exit criteria |
| --- | --- |
| 1. Read-only inventory | Capture baseline counts, identities by UID/email, matches by ID and pair, assignment identities, current selections, profile and binding links, invitation chains, and references to legacy paths. Export only summary counts or redacted identifiers to shared planning material. |
| 2. Backup and dry-run plan | Create and verify a restricted recovery snapshot before any change. Produce an idempotent field-level plan with expected before-values, intended after-values, and conflicts. Validate the two protected cohort ט selections explicitly against the current live snapshot. |
| 3. Additive compatibility | Verify the transitional rules with both legacy and migrated records before deployment. Retain existing portal queries and keys. Verify UID role-profile reads, assignment revocation, the legacy approval transaction, and denial of private intake and history to participants before applying the migration. Keep Auth credentials and existing data intact. |
| 4. Cohort ט pilot | Apply only separately approved, guarded enrichment writes for cohort ט. No workbook-driven match replacement. Reconcile old and new views, both selections, exact scores and ranks, profile exposure, binding state, and invitation history. Defer all other cohorts. |
| 5. Cutover and retirement | Move source-of-truth reads to assignments after reconciliation. Keep compatibility projections and rollback available. Separately authorize archive/retirement only after exhausting legacy references and after the agreed observation period. |

## Application compatibility rollout

Verify and deploy the revised rules before releasing the app. Check legacy and additive selection transactions, both assignment-scoped portal reads, admin actions, and the approved invitation flow. Reconcile missing or contradictory legacy selection pointers before removing the compatibility checks. The app keeps them to protect concurrent selection and to support old consumers.

Both portals can read canonical profiles and recipient-specific assignment disclosures, with legacy profile fallback. The mentor-facing shared-interest tags still use the legacy approved projection for the current assignment. My Mentor also retains its selected-match fallback. Workbook import alone does not publish profile enrichment.

### Publish an approved assignment profile

Use trusted credentials and the UID of a current admin with Boolean invitation approval permission. Preview one subject at a time. The command derives values from the verified current assignment, the canonical account, and only the requested shareable source fields. It prints the reviewed projection and hash in the local operator terminal. Avoid capturing preview output in a shared log. The consent reference identifies the recorded approval for the requested fields.

```sh
node scripts/publish-assignment-profile.mjs --live --mentor-key "$MENTOR_KEY" --operator "$OPERATOR_UID" \
  --subject mentor --fields summaryEn,summaryHe,email --consent-ref "$CONSENT_REF"
node scripts/publish-assignment-profile.mjs --live --mentor-key "$MENTOR_KEY" --operator "$OPERATOR_UID" \
  --subject mentor --fields summaryEn,summaryHe,email --consent-ref "$CONSENT_REF" --confirm "$APPROVAL_HASH"
```

Use `--subject mentee` for the profile shown in My Mentee. Pass the complete set of consented optional fields for that view. Omitted fields are withdrawn when the new projection replaces the old one. With no fields, the view contains only the approved name. The confirmation is tied to the assignment instance, reviewed values, operator and previous projection version. Publication sends no mail and does not modify the assignment or role records.

### Enrich a canonical profile by UID

The trusted publisher uses the standing V2 disclosure policy. Mentor profile content is available to recommended mentees and the assigned mentee. Mentee profile content is available to the assigned mentor. Workbook contact is available only through the exact assignment recipient's disclosure. Directional reasons and other pair-specific content keep their existing approval checks.

```sh
node scripts/publish-assignment-profile.mjs --live --bulk --operator "$OPERATOR_UID" --workbook "$HOME/Downloads/cohort_t_matches_v2.xlsx"
```

This previews all workbook profiles without writing. Review additions, unchanged fields, and holds in a private terminal. Append `--confirm "$APPROVAL_HASH"` to the same command for a separately authorized apply. The confirmation binds the target, operator, workbook hash, UID, role, audience, verified intake and profile versions, and exact additions. A hold blocks the whole batch. Existing names remain intact, including when the workbook name differs. Use `--uid --subject --fields` in place of `--bulk` for a narrower canonical preview.

To preview verified workbook contact for one existing assignment, use the same publisher with `--mentor-key "$MENTOR_KEY" --subject mentee --fields email,phone --workbook "$WORKBOOK"` and the target and operator options. The confirmation covers the exact recipient and assignment instance. The workbook mode writes only the recipient disclosure. It preserves existing approved directional reasons and holds conflicting contact. General enrichment never writes contact or pair content.

## Approved cutover plan

The profile and invitation cutover was reported deployed on 9 December 2026. Steps 1, 2 and 4 describe the prior rollout. Step 3 continues with canonical mentee ownership. Use the [cutover backfill commands](MIGRATION_PLAN.md#final-cutover-backfill) for dry-run, apply, reconciliation and rollback. See the [exact schema and retirement contract](DATABASE_SCHEMA.md#target-schema-and-access-contract).

| Order | Change and dependency |
| --- | --- |
| 1 | Capture a fresh recovery baseline. Reconcile UID, mentor key, match ID, assignment timestamp, first events, existing profile consent and invitation ancestry. Archive any distinct evidence that cannot be reconstructed before dropping a field. Keep Auth accounts and credentials in place. |
| 2 | Backfill `users/{uid}.selection` only where the role, legacy pointers, selected match and current assignment agree. Preserve existing selection timestamps and first events. Review canonical data for the approved audience, backfill recommendation lookup records by existing match ID, and backfill assignment-scoped recipient disclosures without widening consent. Preserve direction-specific reasons only when the current match and approval reconcile. Audit recommendation snapshots for contact details. Reconcile the existing invitation history by ID and preserve original receipts. Keep both formats available for rollback. Deploy the dual-write client and compatible rules together. Once the new rules are active, a client writing only the legacy lock cannot create a selection for an existing mentee user document or clear a selection that has a canonical lock. Ask operators and active users to refresh before resuming selection writes. The previous trusted reset CLI cleared both locks during that rollout. |
| 3 | Switch the portal loaders, admin, recommendation queries, rules and selection transactions to canonical profiles and `matches.menteeUid`. Verify profile lock, match and assignment updates commit atomically. The V2 importer and welcome/reset tools follow canonical mentee ownership. Directory and reverse binding migration is a separate step. Historical recovery tools retain their source format. |
| 4 | Roll out both portals’ exact canonical and disclosure reads with legacy fallback. The local publisher keeps legacy assignment publication available and supports verified UID-based enrichment with consent for the canonical audience. Canonical publication excludes contact and pair-specific reasons. Verify that direct reads expose only shareable profiles and that unrelated accounts cannot retrieve disclosures. Switch invitation approval, the worker, resend and reconciliation together to `invitations`. Drain and disable the old delivery writer before enabling the new one. Follow the invitation cutover gate below. Verify projection revocation, recommendation visibility, denial of private data, and delivery idempotency. |
| 5 | Observe the agreed rollback window. Confirm that deployed rules, clients, operators and external consumers have stopped using the retired paths. Review a field/path retirement manifest and obtain separate approval before any cleanup. Keep recoverable archives. |

Before retirement, rollback restores compatible readers, writers and rules against the retained records after reconciling writes made during cutover. Keep new selections and delivery receipts. Never replay delivery or restore older data over subsequent activity.

### Invitation cutover gate

1. Pause legacy approvals. Resolve legacy approved, preparing, sending, uncertain, and still-current retryable failed jobs before switching. Reconcile ambiguous delivery using provider evidence. Keep original receipts and their history copies. Stopping a process alone does not resolve a send already handed to Gmail.
2. Stop legacy workers and schedules on every operator host and retire their dispatch access before enabling the canonical worker. The old worker uses the Admin SDK, so Firestore Rules alone cannot fence an older copy. Switch rules, the localhost approval app, and the worker together. The new rules deny legacy approval, and the new worker only claims canonical jobs. It blocks unresolved legacy work before claiming and at the dispatch checkpoint. A legacy record with the same ID also blocks canonical dispatch.
3. Use the existing inspect and reconcile commands for canonical jobs and unresolved legacy receipts. Reconciliation sends no mail. Resends create a fresh canonical job and use the original legacy receipt or prior canonical sent job to verify assignment and recipient. Keep the legacy receipt path until an approved replacement can verify the same evidence.

## Additive migration plan

The [additive plan](MIGRATION_PLAN.md) records the dry-run result, proposed operations, dependencies, and rollback gates.

## Local backup and dry-run commands

Run from the repository root with Firebase Admin credentials for
`mentor-mentee-mvp` and both emulator host variables unset. Use a credential
with read access to Firestore and Auth account metadata. The recovery
script has no apply mode and never provisions accounts or changes Firebase.

```sh
node scripts/migration-recovery.mjs --live --backup
node scripts/migration-recovery.mjs --live --dry-run --workbook "$HOME/Downloads/cohort_t_matches_v2.xlsx"
```

- Both commands write sensitive output only under the existing gitignored
  `private/architecture-migration/` directory. Directories are owner-only and
  files are mode 0600. Keep the directory on encrypted storage. The script
  does not encrypt the JSON itself. Do not email, commit, or share the raw
  files.
- Backup recursively discovers Firestore collections, including children
  beneath missing ancestor documents in the default database. It preserves
  document paths, typed values, timestamps and source versions, and exports
  paginated Auth account metadata. A backup is complete only when the
  manifest exists and both SHA-256 checksums match. The manifest records the
  repository rules hash, not the deployed rules release.
- Dry-run writes a content-addressed plan. Identical inputs and relevant
  source state produce the same report path. It reports workbook shape and
  joins, resolved mentor keys, missing mentor Auth accounts, role conflicts,
  legacy references, protected assignments, and date ambiguities for unmatched or ambiguous live pairs.
  The plan includes provisioning, profile, UID reference and private invitation history operations with source versions, plus verified cohort ט enrichment.
  Background and match text are private review candidates. They require a
  reviewed target mapping and sharing approval. Workbook validation issues or holds exit with code 2 and block execution.
- Existing matches keep their exact Firestore `generatedAt` timestamp,
  including seconds and nanoseconds. The planner validates the workbook cell
  without interpreting its timezone. Time-basis review applies only to any
  separately approved future creation.

## V2 recommendation import

V2 is separate from the one-time additive migration. Coordinate the two operations. Review a connected preview before using the importer with write credentials. The legacy V1 command remains available for dry runs and isolated legacy fixtures. Live V1 writes are disabled during migration.

```sh
npm run import-v2 -- "$WORKBOOK" --dry-run
npm run import-v2 -- "$WORKBOOK" --dry-run --live
npm run import-v2 -- "$WORKBOOK" --live --new-match-offset="$VERIFIED_OFFSET"
```

The first command validates the workbook locally when no emulator hosts are set. Connected preview uses the same identity, ownership and selection checks as apply and needs `MENTOR_KEY_SECRET`. Add `--new-match-offset="$VERIFIED_OFFSET"` to a connected preview when creating matches. Set the offset in `±HH:MM` format to the workbook's verified UTC offset for all new match timestamps. Split imports by mentee if new timestamp rows use different offsets or exceed 450 Firestore writes. Existing pairs keep live timestamps.

Apply revalidates before provisioning, then reads current selection, match and assignment state in the Firestore write transaction. Firestore commits the workbook changes as a unit. Auth provisioning is separate and uses the existing random-password reservations. Resume with the same workbook and owner-only local output directory after an interruption. Existing accounts and credentials are reused. The onboarding CSV requires a valid reserved UID, email, and password before publication. It lists the email and optional name and cohort, leaving missing metadata blank. Passwords stay in the private reservation until the CSV is published. Keep reservation and export files private. The importer sends no invitations, links, or emails.

### Backup limitations

The backup is a rolling SDK traversal and separate Auth enumeration, not a
cross-service point-in-time snapshot. Pause relevant writes for the final
recovery capture and reconcile once more before migration. Files contain
Auth metadata only. They cannot restore passwords, tokens, or providers'
credentials. Preserve existing Auth accounts in place. The backup does not
capture other databases or tenants, deployed rules, indexes, IAM, or managed
Firestore restore settings. Capture relevant configuration separately for
cutover, and prefer a separately authorized managed backup for
disaster recovery when available. The executor can reverse its own Firestore writes using the original backup and journal. The backup has no general restore command. Validate
typed decoding and recovery in a separate non-production environment before
relying on the format. Retain the original backup and a checksum-verified
encrypted copy separately.

## Backup and rollback

- Capture and reconcile a read-only Firestore inventory covering the affected collections and all dependent documents, including invitation resend chains and reset journal subcollections when present. Keep exact document IDs, timestamps with precision, missing versus null values, and assignment identity. Record the project, time, rules revision, per-collection counts, and checksums. Keep encrypted, access-restricted copies outside the repository. Treat workbook and backups as personal data.
- Reconcile Auth through metadata only: UID, canonical email, providers, and disabled state. Do not retrieve password hashes or normalize accounts by resetting, recreating, or rebinding them. Firestore snapshots do not substitute for Auth. The preservation strategy is to leave Auth itself in place.
- Keep the already exported two-mentee workbook as a targeted match reference. It preserves selected decisions and includes a summary sheet, so it is a verification artifact. The recovery snapshot must also cover original document IDs, profiles, assignment timestamps, and invitation history.
- Before pilot writes, identify any jobs in flight and agree on a brief coordination window with enrollment, import, reset, and delivery operators. Use preconditions for expected field values and assignment versions. Abort on live drift, lost references, protected selection changes, score/rank mismatches, or any broadened access.
- Roll back by restoring prior readers, rules and writer behavior, then reversing only the migration's journaled writes after rechecking their versions. Keep post-snapshot selections and delivery events. Never replay a send or restore the entire database over newer activity. Validate recovery against a separate non-production copy before authorizing a live cutover.


### Canonical mentee ownership and feedback

Mentee and admin clients select using the same three records: the UID-owned match, `users/{menteeUid}.selection`, and the assignment keyed by mentor key. Admin clear updates those same records together and preserves first-selection history. Mentee feedback changes the owned match decision and private user counter in one transaction. Follow the [paused rollout and reconciliation procedure](MIGRATION_PLAN.md#canonical-mentee-ownership-release) before enabling the new client and rules.


### Transitional mentor directory rollout

Pause approval and the invitation worker. With a fresh recovery backup, run `node scripts/audit-mentor-invitation-cutover.mjs --live`. The read-only audit lists assignments whose canonical UID, mentor key, Auth account, match or selection needs review. Resolve every hold before rollout. Provision missing mentors through trusted V2 import and verify the existing match and assignment IDs and timestamps. Review any inconsistent references in place under separate authorization. Keep queued work and original receipts for reconciliation. Switch the approval rules, admin client and worker together, and resume dispatch only after a fresh audit returns zero holds. Retain the display directory and legacy migration and recovery inputs through the rollback window.

### V3 verification and rollout

Reconcile legacy sources with the [V3 migration procedure](MIGRATION_PLAN.md#v3-cutover). The reviewed historical mentee profile has a one-time backfill for ten absent fields whose approved projection and stored intake agree. The backfill preserves both source records and leaves access approval to the admin. Verify Top-N recommendation behavior, independent admin approval, both portal views, revocation and resend in emulators. Pause writers and workers before production backup and migration. Coordinate Hosting, rules and worker changes under the write pause. Require explicit review of every existing selection before granting V3 access.
