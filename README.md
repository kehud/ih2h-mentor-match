# Ih2hMentorMatch

The operator verified production Hosting and final Firestore rules after V3 cutover. Start with the [Mentor Platform 2.0 assessment](docs/MENTOR_PLATFORM_2.md) for feature coverage, diagrams and proposed phases. See the [V3 workbook contract](docs/EXCEL_V3.md) and [assignment access rules](docs/DATABASE_SCHEMA.md#v3-access-and-storage). The operator reports four legacy collections and 75 legacy fields removed. Further cleanup requires a separate audit and approval.

## Local maintenance

Use Node 24.24.0 as in the [Hosting workflow](.github/workflows/firebase-hosting-live.yml). The local dependency update uses Angular and AngularFire 22, Firebase 13 and Admin 14. Keep TypeScript 6 and Jasmine 6 for compatibility.

Review install scripts individually when the lockfile changes. The current lock flags esbuild for binary setup, @parcel/watcher for optional source builds, lmdb and msgpackr-extract for native bindings, and fsevents for macOS file watching. @firebase/util can write environment defaults into its distribution and protobufjs checks dependency version conventions. No blanket approval is required. Verify a clean Linux install separately before release.

## Development server

To start a local development server, run:

```bash
ng serve
```

Once the server is running, open your browser and navigate to `http://localhost:4200/`. The application will automatically reload whenever you modify any of the source files.

## Code scaffolding

Angular CLI includes powerful code scaffolding tools. To generate a new component, run:

```bash
ng generate component component-name
```

For a complete list of available schematics (such as `components`, `directives`, or `pipes`), run:

```bash
ng generate --help
```

## Building

To build the project run:

```bash
ng build
```

This will compile your project and store the build artifacts in the `dist/` directory. By default, the production build optimizes your application for performance and speed.

## Running unit tests

To execute unit tests with the [Karma](https://karma-runner.github.io) test runner, use the following command:

```bash
ng test
```

## Running end-to-end tests

For end-to-end (e2e) testing, run:

```bash
ng e2e
```

Angular CLI does not come with an end-to-end testing framework by default. You can choose one that suits your needs.

## Additional Resources

For more information on using the Angular CLI, including detailed command references, visit the [Angular CLI Overview and Command Reference](https://angular.dev/tools/cli) page.

## Admin dashboard

The admin dashboard has Mentees, Mentors, and Relationships tabs. The shared
cohort selector includes **All cohorts** and **Unspecified**. Unspecified
covers mentee profiles with a missing or blank cohort. Summary buttons filter
the current tab. The tables show dates as DD/MM/YYYY. **Details** opens
contact information, full timestamps, and secondary fields for the selected
record. **View Top 3** opens the mentee’s recommendations and match controls.
Relationships shows recorded assignments and lifecycle status.

For a specific cohort, Mentors includes mentors linked to its mentees by a
current match, assignment, or selection. Availability reflects the mentor's
assignment across all cohorts. Relationships shows current saved mentee
selections, most recent first, including older selections with missing match
or mentor details. A saved selection supports **Selected**. **Pending Invitation** and **Invited** use recorded approval and delivery
states. **Connected** uses the Phase 2 portal access event.

The Excel workbook keeps the Mentees, Mentors, and Recent Selections sheets.
Mentees and Mentors reflect their current cohort, search, and status filters.
Recent Selections contains the five latest selections across cohorts. Tabs,
filters, and expanded details reuse the dashboard snapshot. Use **Refresh**
to load current data from Firestore.

## Mentor Portal Phase 2

Mentors sign in through the existing login and land on **My Mentee**. The
page supports English and Hebrew. The mentor role and key identify the account.
Selection reserves a mentor. An admin must approve access for the exact
assignment before either participant can read the counterpart profile.
The portal shows shareable fields, consented contact and the recipient's
match details. Invitation delivery does not grant access. Revocation or
reassignment closes the old pair's access.

The first successful approved profile view in each portal visit records
server timestamps on the mentor user and current assignment. The assignment
marker includes the mentee UID and exact assignment timestamp. Admin
Relationships shows **Connected** when that marker matches the current
assignment and the saved selection belongs to the same mentee. Connected
records portal access rather than contact or a meeting.

## Mentor Portal Phase 3

**Approve Invitation** appears in Relationships on loopback hosts for signed-in
admins whose `users/{uid}` document has `role: 'admin'` and Boolean
`canApproveInvitations: true`. Use the Firebase Console or trusted Admin SDK
to set the field on the existing admin user. Missing or false permission
denies approval, and the delivery worker checks it again before sending.
Firestore rules block clients from modifying role or permission and enforce
the current assignment, saved selection, approved access for the exact pair, and mentor
recipient. The loopback restriction applies to the UI. Firestore rules cannot
authenticate the browser's host.

Choose **Approve Invitation**, confirm the mentor, recipient email, and
mentee, then copy the invitation ID. After a successful send, use
**Resend Invitation** to explicitly queue a new job for the same assignment
and recipient while the mentor is still unconnected. Approval and delivery
both check for a connection. Run the same worker command with the new ID. The worker
generates a fresh setup link for the existing bound account without
changing its password. The dashboard shows the last successful send date
and flags unconnected mentors seven days after the first successful send.
This is a follow-up indicator and does not indicate link expiration.

Queueing an invitation does not provision an account or send mail. Run the local worker from the
repository root. It uses the existing Firebase Admin credentials and Gmail
Desktop OAuth configuration in `private/gmail/credentials.json`. The sender
must be authorized for the Gmail mailbox. The branded message links to the
existing password-setup route on the hosted app, which needs the mentor role
and My Mentee route available before real invitations go out.

New approvals and sends use `invitations`. Before enabling them, pause legacy
approval, drain or reconcile legacy delivery, and stop all old worker processes
and schedules. Follow the [invitation cutover gate](docs/FLOWS.md#invitation-cutover-gate)
before switching rules and workers. The canonical worker cannot detect old jobs
or reconcile legacy sends. Preserve originals and verify the structured receipt
on the non-dispatchable history copy before enabling resends.

```sh
# Read-only status and recipient check for the configured live project
node scripts/mentor-invitations.mjs --live --invitation INVITATION_ID

# Provision or reuse a compatible mentor account and send via Gmail
node scripts/mentor-invitations.mjs --live --send --invitation INVITATION_ID --from SENDER_EMAIL

# Reconcile a verified delivery or a verified non-delivery
node scripts/mentor-invitations.mjs --live --invitation INVITATION_ID --reconcile delivered
node scripts/mentor-invitations.mjs --live --invitation INVITATION_ID --reconcile not-delivered
```

Preview the invitation with sample names and a placeholder password link.
This command writes HTML only and does not connect to Firebase or Gmail.

```sh
node scripts/preview-mentor-invitation.mjs > /tmp/mentor-invitation.html
```

Use the same ID for retries after confirmed failures. A resend after successful delivery has a new ID. The worker checks the approval again before
dispatch, accepts only a compatible bound mentor account, and leaves
conflicting accounts intact. It records approval and delivery timestamps
and uses a durable dispatch state to prevent automatic resends after an
ambiguous Gmail response or process exit. For `sending` or `uncertain`,
confirm the original worker has stopped and allow at least ten minutes.
Inspect the sender's Sent mailbox by the recorded Message-ID. Reconcile only
after establishing the outcome. Reconcile as `not-delivered` before
retrying a confirmed non-delivery. Refresh Relationships to see the latest
delivery state. Connected takes precedence when the current assignment has
a verified portal access event.

Regression coverage lives in `scripts/test-mentor-portal.rules.mjs` and
`scripts/mentor-invitations.test.mjs`. The worker unit cases inject Auth,
Firestore, and email doubles. Firebase rules cases require local emulators.

## Match removal tests

Run the browser tests with `npm test -- --watch=false --browsers=ChromeHeadless`.
Run `npm run test:rules` with Firebase CLI and Java 21+ available on `PATH` to test
Firestore authorization against the local emulator. The rules tests use only the
`demo-match-removal` project and never connect to production.

## Admin match and mentor maintenance

The dashboard uses canonical mentor profiles and authorized user records for
names and email. Assignments and selection locks determine availability.
Refresh the Admin Panel after importing matches.

Each dashboard refresh caches ranked match roots. Opening Top 3 reads the
mentee view for each listed match, including additional recommendations.
The local admin and mentee readers show empty reasons and areas when that view
is absent. Mentor-facing details stay separate.
Successful removals update both caches and the displayed
mentor match count without another query. Deletion still uses a transaction to
check the current match, mentee selection, and mentor assignment, regardless of
cached availability. Only the specific match is deleted.

On investigation, the deployed Firestore release (updated 2026-09-15) still had
`allow create, delete: if false` for matches, while the local rules allowed safe
admin deletion. This deployment mismatch caused deletion to fail even for
unassigned mentors. Deploying the UI alone cannot enable deletion. The local
rules keep all existing selection restrictions and require an admin role,
unselected match/profile, and no mentor assignment for deletion.

Deployment steps (not performed as part of this change):

1. Run the browser and emulator tests above.
2. Deploy the reviewed rules first:
   `firebase deploy --only firestore:rules --project mentor-mentee-mvp`.
3. Build with `npm run build`, then deploy the UI:
   `firebase deploy --only hosting --project mentor-mentee-mvp`.
4. Reload the Admin Panel, verify removal with an admin account, and confirm
   selected/assigned matches remain blocked. No import, migration, Cloud Functions,
   new indexes, or billing-plan change is required.

## Historical V1 import by mentee email

For current imports use the [V3 workbook and commands](docs/EXCEL_V3.md).

The importer validates every nonempty worksheet against the bilingual match export
format before making any writes. It groups rows across sheets by trimmed,
lowercased mentee email and collapses identical duplicates. The optional columns
`menteeName` and `cohort` apply to every row for that mentee. Enter a consistent
value wherever the column is filled in. Older bilingual
exports may omit both columns. For a newly created account, an omitted name or
cohort produces a blank CSV cell. When provisioning a missing profile for an
existing account, the Auth display name takes precedence.

Run from the repository root with the existing `MENTOR_KEY_SECRET` in your
environment. Keep this secret stable because it determines mentor identity.

```sh
node --env-file=.env scripts/import-matches.mjs /path/to/matches_output.xlsx --dry-run
npm run test:import
npm run test:rules
npm test -- --watch=false --browsers=ChromeHeadless
```

With no Firebase target, `--dry-run` validates the workbook offline and reports
counts for mentees, incoming matches, and duplicates. Counts that depend on saved
data are `null`. Run with both local emulators to preview the actual changes
against their data. Remove `--dry-run` to apply them. The emulator tests require
the Firebase CLI and Java on PATH.

```sh
firebase emulators:exec --only auth,firestore --project demo-mentor-import \
  'node --env-file=.env scripts/import-matches.mjs /path/to/matches_output.xlsx --dry-run'
```

Pass `--live` with both emulator host variables unset to target the configured
Firebase project. Combine `--live` with `--dry-run` for a read-only preview. The
importer checks the Admin service account project against `.firebaserc`. Set
`GOOGLE_APPLICATION_CREDENTIALS` to override the repository-local service account
path. Obtain approval before applying a live import.

Each imported mentee gets the workbook's complete match set in one Firestore
transaction. Existing ranks can be reused. The transaction clears the current
selection and removes all assignment records owned by that mentee, including
orphaned records. It preserves the first selection timestamp and other profile
data, including the stored cohort. Existing Auth accounts, UIDs, and passwords are
reused. Missing accounts and missing UID-keyed profiles are provisioned as before.
Mentees absent from the workbook retain their matches, selections, and assignments.

The import and connected preview report `replacedMentees` (existing match sets
that change), `replacedMatches` (documents rewritten at the same ID),
`deletedMatches`, `addedMatches`, and `existingMatches` (identical documents).
`resetSelections` counts profiles cleared and `resetAssignments` counts assignment
documents removed. Repeating an import with the same workbook and no intervening
changes leaves match and selection state intact.

An existing cohort that differs from the workbook appears as a conflict. The
match replacement still applies and the stored cohort is preserved. Runtime
errors are reported per mentee. Errors and conflicts produce a nonzero exit status.

The summary lists any onboarding CSVs under the Git-ignored
`private/import-*` directory. They contain `name,email,cohort`. Only newly
provisioned accounts receive an onboarding row. Their initial random passwords
are held in owner-only pending files during import recovery and cleared after
the export is durable. Keep the local import directory when retrying an
interrupted import. Its existing match replacement behavior still applies.

## Password setup and recovery

The app supports Firebase Auth action codes at
`https://mentor-mentee-mvp.web.app/password-setup`. The Hebrew/English screen
verifies the code, asks for a new password twice, and sends the user back to
sign in. Gmail messages go directly to this screen using a Firebase Admin
SDK reset code. **Forgot password?** uses Firebase's built-in reset email
and default Firebase-hosted handler. Use it to request a replacement when
a Gmail setup link expires or has already been used.

Before enabling this flow in a Firebase project:

- Configure Authentication's password policy in **Require** mode with at least
  eight characters, a lowercase letter, and a digit. Leave forced upgrade at
  sign-in disabled if you need to preserve existing passwords.
- Put the updated Firestore rules in place before running administrative
  resets. The reset script depends on these rules to reject ID tokens that
  were already issued when the reset started.

See [Firebase password policy](https://firebase.google.com/docs/auth/web/password-auth)
and [Firebase password recovery](https://firebase.google.com/docs/auth/web/manage-users#send_a_password_reset_email).
The app uses Firebase Hosting and Authentication on Spark. No email template
configuration change is required.

## Administrative password resets

Use a CSV with an `email` column and optional `name` and `cohort` columns.
Legacy password columns are ignored. All distinct accounts are checked before
resetting any password.

```sh
# Offline CSV check
node scripts/reset-passwords.mjs /path/to/input.csv --dry-run

# Local integration test with both emulators
npm run test:reset-passwords

# Live operator command, after enabling the updated Firestore rules
node scripts/reset-passwords.mjs /path/to/input.csv --live
```

The script blocks Firestore access during the reset, rotates the password to an
undisclosed random value, and revokes Firebase refresh tokens. Firestore
requires a password sign-in after the recorded revocation second. The account
UID and its login history, profile, selections, and assignments stay intact.
Once complete, pass the generated owner-only `private/reset-*/setup-*/credentials.csv`
to the Gmail mailer. This CSV contains reset IDs and no passwords.

After a partial failure, retry with the same input bytes and local output
directory. For a process that was interrupted and left `in-progress.lock`,
first verify every process using that batch has stopped, then remove only
that lock and retry. Until recovery succeeds, an in-progress account stays
blocked. Keep the local batch records. Use a distinct input file for a
deliberate later reset. A completed legacy batch remains a no-op, and a
pending legacy batch requires an explicitly new input file.

## Send setup and reset emails locally

Use Node.js 24. Enable the Gmail API and create a **Desktop app**
OAuth client. If Google consent is in Testing, add the sender as a test user.
Live mode also uses the existing Firebase Admin service account setup
(`GOOGLE_APPLICATION_CREDENTIALS` or the app's default private JSON file).

```sh
mkdir -p -m 700 private private/gmail
chmod 700 private private/gmail
install -m 600 /path/to/downloaded-client.json private/gmail/credentials.json

# Offline validation. This is also the default with a CSV alone.
node scripts/send-welcome-emails.mjs private/import-example/credentials-example.csv --dry-run

# Send a synthetic email with an inert link to your own mailbox.
node scripts/send-welcome-emails.mjs --test you@gmail.com

# Use the importer CSV for welcomes or the reset script CSV for resets.
node scripts/send-welcome-emails.mjs private/import-example/credentials-example.csv --live --from you@gmail.com

# Run the local tests with mocked Google requests.
node --test scripts/send-welcome-emails.test.mjs
```

Open the printed Google consent URL on first send and select the sender
mailbox. OAuth requests only `gmail.send` and saves its refresh token under
`private/gmail/`. Both send modes use the specified Gmail mailbox. Test
mode accepts no CSV and never calls Firebase. Live mode generates one-time
setup links using Firebase Admin. Welcome and reset emails contain no
passwords. Use owner-only CSV files under `private/` (`0600` files and
`0700` directories).

Keep `private/gmail/deliveries/` between runs. An address has one welcome
delivery record and a separate record for each administrative reset ID.
Each test invocation gets a fresh delivery ID.
The tool skips past production attempts and rejects reset IDs that are still pending
or have been superseded. If a recipient needs another valid link after Gmail
accepted a message, direct them to **Forgot password?**. Logs show CSV
record numbers, message IDs, and outcomes. They omit passwords, action links,
and tokens.

Check Gmail Sent by message ID before retrying an uncertain result. If you
establish that the message was never sent, or resolve a definite Gmail
rejection, stop any running mailers and remove only the corresponding
`private/gmail/deliveries/<message-id-local-part>.json` record before retrying.
Firebase link generation failures can be retried directly. Failed or uncertain
deliveries and validation errors exit nonzero.

### End-to-end Gmail setup-link test

Use a dedicated Firebase test mailbox you control. From the repository root,
preview the account and missing documents with read-only Firebase access, then provision the reserved UID
`welcome-email-e2e` in the configured Firebase project.

```sh
node scripts/provision-welcome-test-account.mjs --email dedicated-test@example.com --dry-run
node scripts/provision-welcome-test-account.mjs --email dedicated-test@example.com --live
```

Replace `dedicated-test@example.com` with your test mailbox. Live mode uses
the existing Firebase Admin credentials. It creates the reserved Auth account only if missing and creates only missing
mentee role and profile documents. An existing matching Auth account and
its password are preserved. It rejects conflicting documents, matches, or
assignments. The random password is never printed. Use the setup
link to choose a password.

```sh
node scripts/send-welcome-emails.mjs --test-live you@gmail.com
```

Replace `you@gmail.com` with the Gmail mailbox you authorize. The email is
addressed only to that authenticated Gmail mailbox. The sign-in email shown
inside the message is the dedicated Firebase account. Each invocation has a
fresh delivery ID. Opening the link lets you test password setup and return to
sign-in. The account has no mentee dashboard data. Use `--test` for an inert
link without contacting Firebase.

### Select mentees from Firestore

Use the existing Firebase Admin credentials for these read-only lookups. A
cohort match is exact and case-sensitive. The preview lists names, login
emails, cohorts, and total count. Only eligible mentee accounts are accepted.
CSV dry-runs stay offline, and live CSV batches also verify the accounts against
Firebase before sending.

```sh
node scripts/send-welcome-emails.mjs --email mentee@example.com
node scripts/send-welcome-emails.mjs --emails 'one@example.com,two@example.com'
node scripts/send-welcome-emails.mjs --cohort 'Pilot A'
node scripts/send-welcome-emails.mjs --cohort 'Pilot A' --live --from you@gmail.com
node scripts/send-welcome-emails.mjs --email mentee@example.com --live --from you@gmail.com --resend
```

Live production commands require an interactive terminal. Review the preview
and type `SEND` or `RESEND` as prompted. Existing successful deliveries are
skipped unless you request a resend. A resend generates a fresh setup link
without changing the current password. A recipient must redeem the link to
change their password. Review failed or uncertain delivery records before
retrying. Synthetic and dedicated-account test commands are still available.

## V3 matching

The [Excel V3 contract](docs/EXCEL_V3.md) gives exact worksheet headers and import commands. The [migration plan](docs/MIGRATION_PLAN.md#v3-cutover) covers the rules, admin approval, backup and coordinated rollout.
