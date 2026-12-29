# Additive Firestore migration plan

V3 is deployed. The final V3 section takes precedence over earlier rollout and recovery material. The operator reports four legacy collections and 75 legacy fields removed. Historical inventories and commands do not establish current data or authorize another migration. See the [open checks](../BACKLOG.md#v3-security-and-maintenance).

The [target schema and access contract](DATABASE_SCHEMA.md#target-schema-and-access-contract) defines path and field authority. The additive migration was applied on 4 December 2026. The direct-profile and invitation cutover was reported deployed on 9 December. See the [ownership rollout history](#canonical-mentee-ownership-release). The earlier plan and recovery procedures below are retained for audit and rollback.


## Phase 3 retirement evidence

Offline comparison of the private default-database archives for `mentor-mentee-mvp`. Both file checksums matched in all 13 completed manifests. Document paths and Auth UIDs were unique and counts matched each manifest. All 39 files had mode 0600. An empty directory without a manifest was excluded. These rolling exports establish observed changes between snapshots, not the exact operation times or current live state.

| UTC archive interval in December 2026 | Observed change |
| --- | --- |
| 16th 17:05 to 17th 05:14 | `adminMentors` fell from 32 documents to zero. |
| 17th 05:24 to 13:32 | `mentees` fell from 15 to zero and `mentorBindings` from 32 to zero. |
| 17th 13:32 to 13:36 | 70 `matches.menteeId` and 5 `matches.mentorId` occurrences disappeared across 70 matches. All 71 match IDs and remaining typed payloads agreed. |
| 17th 13:36 to 21st 07:30 | `mentors` fell from 9 to zero. |

The four roots total 88 removed documents. The 75 fields were occurrences of two aliases. The 21 December 07:33 UTC archive still had none of these roots or aliases. Other records changed between some exports, so this comparison does not attribute unrelated writes to cleanup.

### Archived integrity observations

- The latest local archive contained 359 documents and 51 Auth accounts. User and Auth UID sets and normalized emails agreed. All 33 mentor and 16 mentee profiles matched role owners and embedded UIDs. No duplicate Auth emails, mentor keys, match UID pairs or per-mentee ranks were found.
- All 72 matches linked to the expected owners. Eight selections, selected matches and assignments agreed, with distinct participants on each side. All eight lacked an access state in this snapshot. Absence means pending, never approval.
- One private match reason had no parent intake document. Its document ID, mentor path and both UIDs matched the referenced match. Preserve it. All 71 historical recommendation lookups matched the referenced pairs.
- 71 roots held `reasons` and `matchedAreas`. The 70 populated bilingual copies agreed with mentee views in both languages. One root held empty maps. No equivalent mentor-facing content may be inferred from these fields.
- One sent `mentorInvitations` receipt matched the typed history and source path of its non-dispatchable copy. One `mentorSharedProfiles` projection matched the assignment instance. Its profile values including the composed name, contact fallback and mentor-facing text reconciled, but the archive did not establish V3 access approval. No reverse projection was present.
- The subsequent production read found one matching approved assignment and disclosure with the original approval timestamp, one sent receipt with exact typed history and zero reverse projections. Independent consent and deployed-consumer review remain open. Complete the [canonical receipt cutover](FLOWS.md#invitation-cutover-gate) before switching workers. The historical copy alone cannot authorize a resend.

### Directional field retirement status

The 23 December production inventory counted 72 matches, 71 mentee views and two mentor views. Each root field occurred 71 times. The 70 populated bilingual copies had no reported mentee-view mismatch. One pair of empty maps supplied no content to compare. Mentor content has separate provenance and cannot be inferred from these counts.

The operator confirmed deployment `51b3de9` and manual production verification. Both archived mentor views have independent source parity. The [root-details procedure](FLOWS.md#root-detail-retirement-and-recovery) uses only the matching mentee view for root comparisons. The operator confirmed production removal of 142 legacy root fields (`reasons` and `matchedAreas` on 71 match documents) with `verified=true` and zero holds. Backup `backup-e2LFbJ` was used. All 3/3 focused emulator tests passed. The final Firestore rules were restored and verified. Retain the original backup, reviewed preview and retirement receipt for conflict-checked recovery. Other retirement holds remain in force. Before reverting to any client that requires root fields after removal, verify scoped recovery under a write pause.

### Historical projection status

The [historical mentor projection](FLOWS.md#historical-mentor-projection) has a separate local procedure and receipt. Its rehearsal and production disposition are pending. The reverse projection is inactive. Neither scope can be restored using a lookup or root-detail receipt.

### Recommendation lookup status

The 71 archived lookups remain pending a separate [retirement and recovery procedure](FLOWS.md#recommendation-lookup-retirement). Only the lookup children are in scope. Parent profiles, canonical matches, directional views, assignments, selection locks and Auth accounts remain unchanged. Keep the historical cutover and original archives for reconciliation. The preceding root-detail receipt cannot authorize this operation.

### Recovery and retirement limits

`migration-recovery.mjs` exports typed Firestore values and paginated Auth metadata separately. It cannot restore passwords or prove a consistent cross-service instant. Checksums verify file agreement with the local manifest. The stored rules hash identifies repository rules only.

`retire-admin-mentors.mjs` and `retire-legacy-firestore.mjs` check project, database, owner-only files, a backup less than two hours old, checksums, counts, scoped evidence and a confirmation hash. Apply requires explicit writer-pause and consumer-retirement flags, no holds and at most 400 operations. These flags are operator assertions. Directory listing and Auth reads are outside the transaction. Both shared projections and original invitations remain blocked.

`rehearse-legacy-restore.mjs` requires an empty dedicated loopback emulator and compares typed values after creation. Its scopes cover mentees and bindings, or historical mentors and alias-bearing matches. It does not cover the old admin directory, all descendants, shared projections, invitation history or Auth restoration. No restore was executed for this review. Require separate recovery evidence and approval before any deletion.

See the [read-only audit](FLOWS.md#phase-3-read-only-audit) for current-state verification.

## Final cutover backfill

The 6 December read-only run of `scripts/migration-cutover.mjs` found 78 additions and zero holds: 70 recommendation lookups, seven selection locks, and one recipient disclosure. The existing invitation history copy already reconciled. That plan is retained as historical evidence. Use the current ownership release procedure for the next production change. Review the private plan and audit recommendation snapshots for contact text. The backfill leaves identities, credentials, original matches and assignments, legacy profiles and job records untouched. It adds only agreed selection locks, recommendation lookups, approved recipient disclosures and missing non-dispatchable history copies. It does not publish private intake into canonical profiles. Use the separate [UID-based preview and confirmation workflow](FLOWS.md#enrich-a-canonical-profile-by-uid) for approved enrichment.

- **Historical preview.** Run `node scripts/migration-cutover.mjs --emulator --dry-run` with loopback Auth and Firestore. The owner-only plan contains source versions, additions and holds. Exit 2 means review is required. Keep the artifact private.
- **Apply.** Follow the [invitation gate](FLOWS.md#invitation-cutover-gate). Pause legacy and canonical approval and delivery, drain unresolved jobs, and capture a fresh backup using the recovery tool. Pass the generated `--plan` and original `--backup` with `--apply --confirm apply:<plan-hash> --workers-drained`. Live apply also requires `--verified-rules-sha256`. The tool matches backup versions, revalidates the plan in the transaction, and atomically writes the additions and receipt. Repeat apply reconciles the receipt and does not create duplicate records.
- **Reconcile.** Run with `--reconcile --plan <file>` against the same target. The command verifies the receipt, exact target values and versions, and Auth identity evidence. It reports changed non-target source versions for review before reader cutover. Approval and delivery stay paused until the reconciliation is accepted.
- **Rollback.** Pause approvals and both workers again. Pass the same plan and backup with `--rollback --confirm rollback:<plan-hash> --workers-drained` and the live rules hash when applicable. The rollback removes only journaled additions that still match their apply values and versions. It refuses changed targets, new descendants and in-flight delivery. Original records, Auth, and receipts remain. Legacy retirement is a separate operation.

The additive planner and executor compare safe integral workbook numbers with Firestore integer reads for repeat-apply equality. Backups and invitation history retain the typed representation, and comparison preserves negative zero and unsafe integer distinctions.

## Read-only inventory and output

Run from the repository root using the existing read-only Firebase credentials.

```sh
node scripts/migration-recovery.mjs --live --backup
node scripts/migration-recovery.mjs --emulator --dry-run --workbook "$HOME/Downloads/cohort_t_matches_v2.xlsx"
```

The dry run writes a private `plan-*.json` and `roster-*.json` under the gitignored `private/architecture-migration/` directory. The roster lists every mentor directory key, normalized email, display name, existing UID or provisioning operation, role, and enrichment scope. Keep both artifacts private. The plan includes operation IDs, target paths, fields, dependencies, source versions, expected target state, and holds. Exit code 2 means review is required, with artifacts still available.

The previous report counted only missing cohort values as proposals. All 10 workbook mentees already had cohort ט. The new planning scope covers all 31 missing mentor accounts and reuses the one existing mentor identity. The 16 cohort ט mentor candidates and 10 cohort ט mentee candidates have V2 enrichment staged privately. The other 15 new mentor profiles use existing directory data. The 47 workbook matches reconcile to existing pairs. The migration preserves every match's live `generatedAt` including nanoseconds, along with score, rank, decision, and snapshots. Excel timestamps never supply existing match timestamps.

## Execution order and dependencies

| Stage | Additive operation and prerequisites |
| --- | --- |
| Recovery baseline | Verify fresh backup and rules release, agree on a write pause, and reconcile Auth metadata against Firestore. Resolve all holds and reconcile selection markers, selected matches, and assignments. Retain the pre-migration readers and preserve source paths. |
| 31 mentor accounts | Reuse the mentee import provisioning mechanism from `scripts/import-matches.mjs`. Look up exact normalized email, reserve a UID and random initial password in a private durable journal before creating a missing account, and re-read Auth by email after an uncertain result. Reuse a matching existing mentor UID and its credentials. Require a verified role, no competing binding or mentee identity, and operator review of unexpected concurrent accounts. Keep Gmail aliases distinct. Provisioning creates no invitation job, setup link, or email. |
| Role, bindings and profiles | Resolve each `uidFrom` from the journaled account result. Commit the mentor role in `users/{uid}` and reverse binding together after revalidation. Preserve permissions and workflow markers. Create or fill missing fields in role profiles for verified existing identities and newly provisioned mentors. Keep Auth as the canonical email source. Use existing live profile data across cohorts. |
| Cohort ט enrichment | Stage nonblank V2 values with workbook hash and row provenance in private intake for verified cohort ט mentees and mentors represented in their reconciled matches. Fill only verified blank cohort metadata where applicable. Leave conflicting values in place for review. Field-level review and approved projection govern what can be published. Other cohorts use live data only. |
| UID references and relationship protection | Patch UID references within the same match, assignment and approved snapshot IDs. Update a shared snapshot only if its assignment timestamp and mentee UID still match. Preserve every selection, match field, assignment timestamp and access marker. Keep legacy keys and current exclusive assignment semantics through cutover. |
| Unified invitations | Copy verified history to `invitations/{id}` using the existing job ID, source path and exact typed payload. Use the actual UID captured at dispatch and a successful delivery receipt. For legacy jobs, require a sent timestamp, message ID, and matching reserved UID, binding, and Auth email. Resolve unverifiable sent records before apply. Preserve resend ancestry and historical recipients. History copies are non-dispatchable. Reconcile in-flight work and separately inventory any externally held welcome/reset delivery logs. |
| Reconcile and cut over | Resolve references and verify preserved values and access checks before switching compatible readers or writers. Leave legacy fields and collections in place until their consumers and the rollback window are resolved. The local invitation backend follows this migration. |

Every future write needs a current source and target check. Apply equal values as no-ops and hold divergent values. Resolve symbolic UIDs before checking targets. For private V2 intake merge only missing leaves, including nested fields, and retain existing provenance or hold if it differs. A rerun uses the same stable operation IDs and the durable Auth reservation until the result is reconciled.

## Apply and resume

The historical executor now runs only on isolated emulators. Rehearse apply, interruption and rollback with a backup and plan from the same emulator target.

The transitional rules preserve legacy queries and constrain migrated assignments and shared profiles to the verified mentor UID. UID role profiles and unified invitation history use scoped exact-document reads. Verify that the deployed default-database rules match the checked-in rules source, record the deployed release ID, and compute the SHA-256 of the verified deployed source. The executor requires a matching recorded hash as an operator attestation. It does not query the rules release. Client writes to new target collections remain denied. Private intake and the administrative migration journal remain backend-only.

Inside the emulator session, capture a new backup and generate a version 5 dry run using the exact workbook that will be supplied to apply. Check the roster and report, and use the exact paths printed by those commands.

```sh
WORKBOOK="$HOME/Downloads/cohort_t_matches_v2.xlsx"
node scripts/migration-recovery.mjs --emulator --backup
node scripts/migration-recovery.mjs --emulator --dry-run --workbook "$WORKBOOK"

BACKUP='private/architecture-migration/backup-REPLACE_WITH_PRINTED_ID'
PLAN='private/architecture-migration/plan-REPLACE_WITH_PRINTED_HASH.json'
PLAN_HASH="${PLAN##*/plan-}"
PLAN_HASH="${PLAN_HASH%.json}"

node scripts/migration-execute.mjs --emulator --apply --backup "$BACKUP" \
  --plan "$PLAN" --workbook "$WORKBOOK" \
  --confirm "apply:$PLAN_HASH"
```

The initial backup must have started within two hours of apply or resume. The executor verifies both backup checksums, reconciles baseline Auth identities, regenerates the approved plan from current live data, and checks all Firestore source versions again in the commit transaction. Auth uses owner-only durable UID and password reservation files under the plan's local execution directory. Treat those files as credentials and retain securely through recovery. Firestore changes and the private `architectureMigrationJournal/{planHash}` receipt commit atomically, including role and reverse binding. The executor rejects overlapping targets and batches above its transaction limit. It does not switch readers, publish intake, or send email.

After interruption, resume by rerunning the same command on the same operator machine with the same backup, plan, workbook and reservation directory. A committed receipt prevents duplicate writes. If a crashed process leaves `private/architecture-migration/execution.lock`, verify that no other executor is running before removing the empty lock directory. If the baseline expires or the inputs drift, stop and reconcile the journal and any reserved Auth accounts before approving a new baseline. Run only one operator session across machines.

## Isolated rehearsal

`npm run test:import` uses the existing Auth and Firestore emulators to rehearse backup, planning, interrupted Auth creation, apply, resume, rollback, and targeted legacy restore against synthetic data. Both emulator hosts must be loopback and the project ID must begin with `demo-`. Emulator artifacts and operation locks live under a project and endpoint-specific subdirectory. Live recovery supports backup. Historical apply and rollback are emulator-only.

## Rollback command and verification

Pause writers again and retain or restore compatible readers and rules. Use the same backup and plan with the same local execution directory.

```sh
node scripts/migration-execute.mjs --emulator --rollback --backup "$BACKUP" \
  --plan "$PLAN" --confirm "rollback:$PLAN_HASH"
```

Rollback refuses to overwrite newer target document versions or remove newly created parent documents with descendants. It restores only journaled fields and removes only migration-created Firestore documents. It keeps the receipt for audit and leaves Auth accounts intact. Any migration-created identity whose role and binding were undone requires separate operator review before reuse. An Auth-only interruption can be closed with rollback, leaving the reserved identities for reconciliation.


Before execution, verify backup hashes and readability, record the deployed rules version, and rehearse reversal in a separate environment. Record existing Auth UIDs, provider metadata, application roles and bindings. Auth metadata cannot restore passwords, sessions, or MFA secrets, so keeping the original Auth records and credentials intact is a migration requirement.

Journal operation IDs, before-values, target versions, and the outcome of each Auth create. On rollback, pause affected writers, restore compatible readers and access gates, and reverse only migration-owned fields whose post-write versions still match. Preserve newer selections, activity and delivery evidence. Review access for newly provisioned accounts individually. Keep existing accounts intact.

Verify every original UID and provider, unchanged credential settings and representative existing sign-ins, exact original match IDs/ranks/scores/decisions/timestamps, selection and assignment identity, revocation on reassignment, invitation IDs and delivery evidence, and denial of participant reads for private intake and jobs. Confirm provisioning generated no invitation jobs or emails. Record counts, any deliberate exclusions, and version mismatches before closing rollback.


## Canonical mentee ownership release

The canonical profile and invitation cutover was reported deployed on 9 December 2026. The following steps describe the earlier ownership rollout. The last audit found 70 canonical match owners and 7 reconciled locks. The expected metadata gaps were 15 status fields, 14 creation timestamps and 5 first-selection timestamps, with no legacy feedback counters. Refresh these figures during the write pause.

1. Stop the trusted invitation worker, pause client writes, and stop trusted jobs that can change accounts, matches or assignments. Take a fresh backup with `node scripts/migration-recovery.mjs --live --backup`.
2. Run `node scripts/retire-legacy-firestore.mjs --live --dry-run --scope mentees --backup "$BACKUP"`. Require zero holds. Reconcile any ownership, lock, identity or metadata conflicts before retiring legacy records.
3. The earlier metadata backfill is retained for emulator rehearsal. If live canonical metadata is incomplete, hold retirement and review the missing fields.
4. Release Hosting and final rules together under the existing write-pause procedure. Coordinate refresh of old sessions before permitting writes, since the old client writes legacy pointers and the new rules reject those operations. Verify match ownership and denied cross-user access, passed recommendation visibility, feedback cap, atomic selection and admin clear, and assigned access revocation with approved test accounts. Resume only the canonical invitation worker after reconciling pending work.
5. Keep the backup and legacy fields. A rollback before canonical writes can restore the previous client/rules. If canonical writes occurred, pause writers again and reconcile the lock, assignment, match, feedback and first-event state against the backup before reopening traffic on the previous client/rules. Preserve invitation history and never replay delivery during rollback.


## V3 cutover

Historical procedure for the deployed release. Do not repeat these steps as routine maintenance.

Run the V3 workbook and match-view verification in an emulator. Inspect the current production inventory only after separate authorization, pause imports, client writes, approvals and the invitation worker, and take a fresh backup.

```sh
node scripts/migration-recovery.mjs --live --backup
node scripts/migrate-match-views-v3.mjs --live --dry-run --backup "$BACKUP"
```

The preview copies missing mentee reasons and areas from the existing root. It checks keyed private mentor reasons and compares disclosures and projections independently when both are approved for the exact assignment. It checks existing audience detail documents for unexpected fields, invalid arrays and contact-like text even when no historical source exists. Resolve any directional mismatch with the content owner and preserve the original evidence. Review contact consent independently. Pair-specific contact stays in recipient disclosures. Do not infer assignment approval from delivery or selection. Reconcile legacy data and profile coverage before the access change. Run `node scripts/retire-legacy-firestore.mjs --live --audit` to check the historical projection in both directions. Use canonical workbook enrichment for missing person fields. Historical parity previews are emulator-only. Distinguish pending explicit approval and standing retirement holds from missing or conflicting data. Keep historical projections and invitation receipts.

After separate approval, use the identical backup and the confirmed hash with `--live --confirm "$PREVIEW_SHA256" --backup "$BACKUP" --writers-paused`. Repeat the preview with a fresh post-backfill backup to verify zero missing views and review any holds. The migration adds only absent view fields and the ten authorized fields on the reviewed canonical mentee profile. The profile backfill requires the exact selected assignment, matching profile and intake UIDs, historical approval evidence, and identical projection and stored intake text. Existing values and source records remain untouched. Reconciliation requires an empty `profileFieldsToFill` list as well as zero views to fill. It leaves root matches, Auth, approvals, selections, assignments and receipts intact. No historical field or collection is deleted.

Keep automatic Hosting deployment, trusted writers and dispatch paused. Deploy the V3 read-only rules before Hosting so V3 view reads already enforce final authorization and client writes remain disabled. Run from the repository root.

```sh
npm run build
HANDOFF_DIR=$(mktemp -d "$PWD/.v3-handoff.XXXXXX")
node scripts/v3-read-only-rules.mjs > "$HANDOFF_DIR/firestore.rules"
printf '%s\n' '{"firestore":{"rules":"firestore.rules"}}' > "$HANDOFF_DIR/firebase.json"
firebase deploy --config "$HANDOFF_DIR/firebase.json" --only firestore:rules --project mentor-mentee-mvp
node scripts/v3-read-only-rules.mjs --verify-live
firebase deploy --only hosting --project mentor-mentee-mvp
```

Verify the hosted read journeys before reopening client writes. Keep the worker offline.

```sh
firebase deploy --only firestore:rules --project mentor-mentee-mvp
node scripts/v3-read-only-rules.mjs --verify-final
```

Approve verified assignments explicitly. Verify pre-approval denial, both approved views, direct cross-user denial, contact privacy and revocation. Resume only one worker when ancestry and dispatch are reconciled. For rollback, pause writers again and restore the coordinated prior client, rules and worker revisions. Reconcile newer writes and approvals before reopening. Keep the added views, original data and receipts, and preserve any newly published contacts behind safe rules. Do not restore recommendation-based full-profile access while canonical profiles contain contact.
