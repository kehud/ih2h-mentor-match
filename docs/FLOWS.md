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

My Mentee reads only the approved mentee projection. My Mentor uses the existing recommendation and adds approved bilingual copy or contact from the optional mentor projection for the current assignment. The migration and importer do not publish this projection. Use the trusted publication command below after confirming assignment-specific disclosure and contact consent.

### Publish an approved assignment profile

Use trusted credentials and the UID of a current admin with Boolean invitation approval permission. Preview one subject at a time. The command derives values from the verified current assignment, the canonical account, and only the requested shareable source fields. It prints the reviewed projection and hash in the local operator terminal. Avoid capturing preview output in a shared log. The consent reference identifies the recorded approval for the requested fields.

```sh
node scripts/publish-assignment-profile.mjs --live --mentor-key "$MENTOR_KEY" --operator "$OPERATOR_UID" \
  --subject mentor --fields summaryEn,summaryHe,email --consent-ref "$CONSENT_REF"
node scripts/publish-assignment-profile.mjs --live --mentor-key "$MENTOR_KEY" --operator "$OPERATOR_UID" \
  --subject mentor --fields summaryEn,summaryHe,email --consent-ref "$CONSENT_REF" --confirm "$APPROVAL_HASH"
```

Use `--subject mentee` for the profile shown in My Mentee. Pass the complete set of consented optional fields for that view. Omitted fields are withdrawn when the new projection replaces the old one. With no fields, the view contains only the approved name. The confirmation is tied to the assignment instance, reviewed values, operator and previous projection version. Publication sends no mail and does not modify the assignment or role records.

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
