# Operational flows and migration runbook

The rollout steps below are historical. For the selection flow and a separate proposed meeting flow, see [Mentor Platform 2.0](MENTOR_PLATFORM_2.md#current-selection-and-proposed-reporting).

The operator verified production Hosting and final rules after V3 cutover. The final V3 section takes precedence over earlier rollout and recovery material. The operator reports four legacy collections and 75 legacy fields removed. Historical inventories and commands do not establish current data or authorize another migration. See the [maintenance history](../BACKLOG.md#v3-security-and-maintenance).

See [System design](SYSTEM_DESIGN.md), [Database schema](DATABASE_SCHEMA.md), and [Business logic](BUSINESS_LOGIC.md). This runbook covers read-only audits, backups and separately gated write operations.

## Phase 3 read-only audit

Run once from the repository root with authorized Firestore and Auth read access. The live target must be `mentor-mentee-mvp` with both emulator hosts unset. The script uses the existing local credential configuration. It rejects other live projects and accepts no write mode.

```sh
node scripts/audit-firestore-legacy.mjs --live --integrity --max-documents 2000 --max-operations 5000
```

This recursively lists collections, batches document reads and lists Auth accounts separately. It incurs reads. Limits count listed references and Firestore SDK calls, excluding internal pagination and Auth pages. They are not billing caps. Integrity and V3 parity reuse the same Firestore inventory. Avoid overlapping scans during initial review.

The script prints a private JSON path on stdout and aggregate counts on stderr. Keep the owner-only file under `private/architecture-migration/`. Share only aggregate counts. Review `integrity.retirement` for six zeros, `evidence` for current cardinalities, `counts` and `findings` for anomalies, `comparisons` for identity conflicts, and `collections` for unclassified paths and fields. Duplicate counts count affected records. Pseudonyms are local to one report. Successful exit means report creation, not retirement clearance.

Compare against [archived evidence](MIGRATION_PLAN.md#phase-3-retirement-evidence). Missing parents, pending approvals and historical disclosures require context. Confirm any inconsistency against concurrent changes before proposing repairs. The inventory cannot prove consent, password validity, live rules behavior, delivery or deployed consumer retirement.

## Historical mentor projection

Local tooling only. The audited inventory is one `mentorSharedProfiles/{mentorKey}` and zero `menteeSharedMentorProfiles`. The reverse scope remains inactive and blocked. Generic audits retain the hold. The dedicated path requires independent operator evidence. It does not discover deployed consumers automatically.

1. Rehearse on isolated emulators with a synthetic approved pair and a fresh backup. Check rejection of stale approval, changed text or contact, extra records, descendants, a reverse projection, missing evidence and a recovery collision. Verify an exact round trip including the original approval and assignment timestamps.
2. Review deployed portals, rules, trusted publication, fixture cleanup and external jobs. Confirm no active reader requires the projection and no writer can recreate it. Preserve historical readers. Review the original consent, current authorization and protected archive retention separately. Stop on any uncertainty.
3. Pause client and privileged writers including account maintenance. Verify the pause and create a new protected backup. The script checks Auth and child listings outside the transaction. Keep writers paused until the final result is verified.
4. Place an owner-only `consumer-review.json` in that backup directory. Record `target` (the backup manifest project), `scope` (`mentorSharedProfiles`), `backup` (SHA-256 of the manifest file), `release` (reviewed deployment), `evidence` (private review reference), numeric `activeReaders` and `activeWriters` (both zero), and Boolean `rulesChecked`, `consentPreserved` and `archiveRetained` (all true). Never store personal data or raw consent in the review. Use its SHA-256 as REVIEW_SHA. Keep the original review and archive together.
5. Preview with `retire-legacy-firestore.mjs --scope mentorSharedProfiles --backup "$BACKUP" --dry-run` and the target and review flags below. Require one document, zero reverse documents and zero holds. Only after separate authorization replace `--dry-run` with `--apply --writers-paused --confirm "$RETIRE_SHA"`. Retirement requires a backup less than two hours old.
6. For rollback only, use `migration-recovery.mjs --restore-mentor-shared-profile "$BACKUP" --dry-run` with the same flags and original directory. Review current consent again. Recovery requires the original preview and receipt, unchanged protected versions and an absent target. Use a separate recovery confirmation for apply. Restoration creates the original document only and cannot grant V3 access.

Both tools require a target (`--emulator` or `--live`) and `--consumer-review "$REVIEW_SHA" --consumers-retired --consent-reviewed`. For emulators use the same explicit demo project for every step. Preserve the private previews and `mentorSharedProfiles-retired.json`. On interruption or failed verification keep writers paused and reconcile before retrying. Never fabricate evidence.

## Recommendation lookup retirement

Prepared locally for T-021 and T-023. No production retirement is recorded. The active app, rules and V3 importer do not require lookups. Retain historical migration and recovery evidence. Confirm all external consumers and older fixture writers are retired. Rehearse before requesting separate production approval.

```sh
firebase emulators:exec --only auth,firestore --project demo-mentor-import 'node --test --test-name-pattern=recommendationAccess scripts/import-emulator.test.mjs'
```

Pause client and privileged writers, including Auth account maintenance. Verify the pause and keep it through post-write checks. Auth checks and descendant listings occur outside the transaction. The flags attest to the pause and consumer review. Use a new backup created after root-detail retirement, never the earlier root-detail archive.

```sh
node scripts/migration-recovery.mjs --live --backup
BACKUP='/absolute/path/from-backup-output'
node scripts/retire-legacy-firestore.mjs --live --scope recommendationAccess --backup "$BACKUP" --dry-run
```

Require 71 exact childless `mentorProfiles/{mentorUid}/recommendationAccess/{menteeUid}` records with only `matchId`, consistent canonical pairs and zero holds. Review the local preview. Apply rechecks the backup (under two hours old), identities, protected versions, locks, views and assignments. Only the 71 reviewed children can be deleted.

```sh
node scripts/retire-legacy-firestore.mjs --live --scope recommendationAccess --backup "$BACKUP" --apply --confirm "${RETIRE_SHA:?Set reviewed retirement hash}" --writers-paused --consumers-retired
```

Require `verified: true` and retain the private previews, backup and `recommendationAccess-retired.json`. If interrupted, missing evidence or uncertain outcome, keep writers paused and reconcile before acting. For separately approved recovery only, use the same archive. Recovery requires all lookups absent, no children and unchanged protected evidence. Review the independent confirmation before applying. Recovery uses atomic creates and never overwrites a document.

```sh
node scripts/migration-recovery.mjs --live --restore-recommendation-access "$BACKUP" --dry-run
node scripts/migration-recovery.mjs --live --restore-recommendation-access "$BACKUP" --apply --confirm "${RESTORE_SHA:?Set reviewed recovery hash}" --writers-paused
```

Verify the result before restoring and verifying final rules and resuming privileged writers. No invitation or shared-profile retirement is authorized by this scope.

## Root detail retirement and recovery

**Completed production operation.** The operator confirmed production removal of 142 legacy root fields (`reasons` and `matchedAreas` on 71 match documents) with `verified=true` and zero holds. Backup `backup-e2LFbJ` was used. All 3/3 focused emulator tests passed. The final Firestore rules were restored and verified. The commands below document the completed procedure and conditional recovery. Do not repeat the retirement.

The operator verified Hosting deployment `51b3de9`. Before any live change, rehearse with synthetic records, confirm older consumers are retired, obtain separate approval and pause all writers including login timestamps, imports, admin actions and dispatch. The pause flags are operator attestations. Keep the pause through verification. No rules, accounts or infrastructure changes are required by this scope.

```sh
firebase emulators:exec --only auth,firestore --project demo-mentor-import 'node --test --test-name-pattern=root-details scripts/import-emulator.test.mjs'
```

After approval, capture the protected backup and use the printed directory. Both exports must match the manifest, default database, target and counts. Retirement requires a backup started less than two hours ago. Keep all previews and receipts with the owner-only backup.

```sh
node scripts/migration-recovery.mjs --live --backup
BACKUP='/absolute/path/from-backup-output'
node scripts/retire-legacy-firestore.mjs --live --scope root-details --backup "$BACKUP" --dry-run
```

Require 71 documents, 142 fields, 70 exact bilingual pairs, one empty pair and zero holds. Compare ordered string arrays for both languages against the mentee view only. Every match, user, assignment and both view collections must match the export, including creation and update versions. Selection locks, selected matches and assignments must agree. Any drift stops the operation. The preview writes only a private local file. Review its confirmation independently.

```sh
node scripts/retire-legacy-firestore.mjs --live --scope root-details --backup "$BACKUP" --apply --confirm "${RETIRE_SHA:?Set reviewed retirement confirmation}" --writers-paused --consumers-retired
```

The transaction repeats the checks and updates only `matches/{id}.reasons` and `matchedAreas`. Require `verified: true` and preserve `root-details-retired.json`, which pins the 71 post-write versions. If interrupted or verification fails, keep writers paused, inspect the actual outcome and reconcile against the backup before further action. A missing receipt blocks automated recovery. Never fabricate a receipt or retry blindly.

For rollback only, use the original backup and its preview and receipt. The archive may be older than two hours for recovery. Both fields must still be absent on every target, every remaining field must match, and all protected versions must be unchanged. A changed document, even a login timestamp, requires separate reconciliation. Review the distinct restore preview before approving the atomic restoration.

```sh
node scripts/migration-recovery.mjs --live --restore-root-details "$BACKUP" --dry-run
node scripts/migration-recovery.mjs --live --restore-root-details "$BACKUP" --apply --confirm "${RESTORE_SHA:?Set reviewed recovery confirmation}" --writers-paused
```

Require `verified: true` before resuming writers. Recovery restores only the archived map values. It cannot undo newer relationship changes or restore credentials.

The following rollout and cleanup procedures are historical references outside this audit.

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
| 4 | Roll out both portals’ exact canonical and disclosure reads without legacy fallback. The local publisher restricts legacy assignment publication to emulator rehearsals and supports verified UID-based enrichment with consent for the canonical audience. Canonical publication excludes contact and pair-specific reasons. Verify that direct reads expose only shareable profiles and that unrelated accounts cannot retrieve disclosures. Switch invitation approval, the worker, resend and reconciliation together to `invitations`. Drain and disable the old delivery writer before enabling the new one. Follow the invitation cutover gate below. Verify projection revocation, recommendation visibility, denial of private data, and delivery idempotency. |
| 5 | Observe the agreed rollback window. Confirm that deployed rules, clients, operators and external consumers have stopped using the retired paths. Review a field/path retirement manifest and obtain separate approval before any cleanup. Keep recoverable archives. |

Before retirement, rollback restores compatible readers, writers and rules against the retained records after reconciling writes made during cutover. Keep new selections and delivery receipts. Never replay delivery or restore older data over subsequent activity.

### Invitation cutover gate

1. Pause legacy approvals. Resolve legacy approved, preparing, sending, uncertain, and still-current retryable failed jobs before switching. Reconcile ambiguous delivery using provider evidence. Keep original receipts and their history copies. Stopping a process alone does not resolve a send already handed to Gmail.
2. Stop all old workers and schedules and revoke their dispatch access. Keep approvals and privileged writers paused. Rules cannot block Admin SDK writers. The new worker cannot see unresolved legacy work. Require a single sent original, a matching non-dispatchable canonical copy at the same ID and no unresolved sends or collisions. Stop on any discrepancy.
3. Make a fresh protected backup with `node scripts/migration-recovery.mjs --live --backup`. Set `BACKUP` to the printed directory. Preview with `node scripts/backfill-invitation-receipt.mjs --live --backup "$BACKUP" --dry-run`. This one-time tool verifies the typed original, assignment instance, delivery timestamp and mentor identity. It can only add a missing `sentReceipt` map to the existing archive. It cannot authorize or send mail.
4. Only after separate approval, while paused, use the reviewed preview hash with `node scripts/backfill-invitation-receipt.mjs --live --backup "$BACKUP" --confirm "$SHA" --writers-paused`. Take another backup and repeat the preview against it. Require zero additions and verified parity. Retain both backups and the original documents. An old backup no longer matches the updated copy.
5. Coordinate the rules, approval app and worker release. Verify operator-only reads, duplicate rejection, approved resend ancestry, delivery history and connected-mentor denial before resuming. The canonical ID reserves the original ID. Clients cannot create history or modify existing jobs. The worker rechecks the receipt against typed history before claiming and before sending. Reconcile only dispatchable canonical jobs. On failure keep writers paused and preserve both copies for recovery. Do not rerun historical cutover or delete originals.

## Additive migration plan

The [additive plan](MIGRATION_PLAN.md) records the dry-run result, proposed operations, dependencies, and rollback gates.

## Local backup and dry-run commands

Run from the repository root with Firebase Admin credentials for
`mentor-mentee-mvp` and both emulator host variables unset. Use a credential
with read access to Firestore and Auth account metadata. The recovery
script has no apply mode and never provisions accounts or changes Firebase.

```sh
node scripts/migration-recovery.mjs --live --backup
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

The canonical admin directory requires the rules release that authorizes admin reads of mentor users. Verify the rules before enabling the dashboard and retire the old importer only after the canonical dashboard is serving operators. During verification, check admin email visibility and denial of reads by other participants. Retain existing directory records through rollback. Any mentor provisioned solely through the canonical importer during the release needs directory reconciliation before restoring an older dashboard.

### Retire the legacy admin mentor directory

Run the read-only comparison with `node scripts/retire-admin-mentors.mjs --live --audit`. It checks the canonical mentor key, Auth identity, profile UID, email and display name. Review differing values, unmapped fields, missing records and descendants before approving deletion. The report identifies affected records without listing names or addresses.

Confirm the deployed dashboard reads canonical user and profile records before releasing rules that deny client access to the legacy directory. Confirm operators and scheduled jobs use the updated fixture and import scripts. Historical migration and recovery still need archived directory inputs. Keep an owner-only recovery archive and record the compatible release before proceeding. Pause all writers, including trusted tools, for the backup, preview and cleanup. A pause is necessary because Auth and subcollection discovery are outside the Firestore delete transaction.

```sh
node scripts/migration-recovery.mjs --live --backup
node scripts/retire-admin-mentors.mjs --live --dry-run --backup "$BACKUP"
```

Set `BACKUP` to the freshly printed backup directory. The cleanup preview verifies both file checksums and contents for the affected Firestore records, matches Auth identities, and issues a confirmation hash only when there are zero holds. Apply requires separate approval and the same backup and hash. It rechecks the data and deletes only the verified top-level directory documents in one transaction. Re-run the audit afterward and verify zero directory documents.

```sh
node scripts/retire-admin-mentors.mjs --live --apply --backup "$BACKUP" --confirm "$APPROVED_SHA256" --writers-paused --consumers-retired
```

### Review remaining legacy collections

Use the [Phase 3 audit](#phase-3-read-only-audit) first. The older scoped audits in `retire-legacy-firestore.mjs`, `retire-admin-mentors.mjs` and `audit-mentor-invitation-cutover.mjs` overlap this inventory. Reserve them for specific discrepancies. The invitation audit may expose raw paths and UIDs. Keep its output private.

For an eligible scope, pause writers, record deployed versions, check deployed consumers and retain a recoverable archive. Create a fresh backup with `node scripts/migration-recovery.mjs --live --backup`, then run the selected scope with `--live --dry-run --scope "$SCOPE" --backup "$BACKUP"`. Eligible scopes are `mentees`, `mentorBindings`, and `matches`. The matches scope removes only verified `menteeId` and `mentorId` aliases. Apply requires separate approval, the same backup, and `--live --apply --scope "$SCOPE" --backup "$BACKUP" --confirm "$APPROVED_SHA256" --writers-paused --consumers-retired`. Keep legacy archives for the historical planner and rollback. Verify scoped results against the backup and re-run canonical access, assignment and invitation checks before reopening writers.

Rehearse the `mentees` and `mentorBindings` restore from a protected backup on a fresh loopback emulator. The rehearsal verifies both export checksums and compares each restored document's path and typed contents. Firestore assigns fresh system creation and update times. The rehearsal preserves timestamps stored in document fields. Auth metadata is verified as an archive file. Auth accounts and credentials remain outside the restore.

```sh
firebase emulators:exec --only auth,firestore --project demo-legacy-restore \
  'node scripts/rehearse-legacy-restore.mjs --emulator --backup "$BACKUP"'
```

Export `BACKUP` before running the command. Keep the emulator on loopback and its storage ephemeral. Run historical V1, UID repair, additive planning and execution, cutover, and metadata backfill only against isolated emulators. Live backup remains available and recursively archives the collections that are present. The retirement audit and guarded cleanup are the production verification and removal paths for the retired collections.

### Retire historical mentor IDs and match aliases

Rehearse the first backup with `--historical-mentors` on the isolated restore command. It verifies the archived mentor documents and complete match payloads carrying aliases. Keep this first backup permanently as the source of the legacy ID, status and match associations. Canonical roles and assignments continue to use `mentorUid` and `mentorKey`. Legacy status remains archive evidence.

Audit canonical match ownership before switching TEST and operator tools to canonical queries. Verify deployed clients and pause all writers. With a fresh verified backup, preview `--live --dry-run --scope matches --backup "$BACKUP" --archive-historical`. Review every reported historical alias. Require a unique canonical pair, no identity collision, and agreement between the selected match, lock and assignment where applicable. Separately approve apply with the same flags, the match-scoped confirmation, and both writer and consumer attestations. The operation updates only the two alias fields.

After verifying match contents against the first backup, take a new backup. Preview `--live --dry-run --scope mentors --backup "$BACKUP" --archive-historical`. The script holds unknown fields and any mentor document that still has a match alias reference. Separately approve the mentor cleanup with its own confirmation hash. Retain both backups.

### Verify shared-profile parity before retirement

Run `node scripts/retire-legacy-firestore.mjs --live --audit` for assignment-specific field parity. The audit checks canonical profile ownership and allowed fields, selected match identity, and recipient disclosures. Compare the reports for both directions and review historical projections separately. Canonical parity in the report establishes evidence for the next code change. It does not authorize deletion.

V3 uses the exact audience view for directional content. The portal reads approved canonical profiles and may fall back to exact recipient disclosures for contact. It does not directly read the old shared projections. Keep both projection scopes blocked pending parity, consent, recovery and deployed-consumer evidence. Invitation approval and dispatch require the approved assignment, with separate checks on delivery history.

Use verified V3 workbook enrichment for missing canonical profile fields. Historical `--parity-mentor-key` and legacy assignment publication are restricted to emulator rehearsals. Preserve the independent parity, consent and disclosure checks before considering removal.


### V3 verification and rollout

The cutover sequence below is historical. Repeat verification in isolation.

Reconcile legacy sources with the [V3 migration procedure](MIGRATION_PLAN.md#v3-cutover). The reviewed historical mentee profile has a one-time backfill for ten absent fields whose approved projection and stored intake agree. The backfill preserves both source records and leaves access approval to the admin. Verify Top-N recommendation behavior, independent admin approval, both portal views, revocation and resend in emulators. Pause writers and workers before production backup and migration. Coordinate Hosting, rules and worker changes under the write pause. Require explicit review of every existing selection before granting V3 access.
