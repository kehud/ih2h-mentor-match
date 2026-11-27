# Ih2hMentorMatch

This project was generated using [Angular CLI](https://github.com/angular/angular-cli) version 20.3.35.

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

## Match removal tests

Run the browser tests with `npm test -- --watch=false --browsers=ChromeHeadless`.
Run `npm run test:rules` with Firebase CLI and Java 21+ available on `PATH` to test
Firestore authorization against the local emulator. The rules tests use only the
`demo-match-removal` project and never connect to production.

## Admin match and mentor maintenance

The mentor table displays mentors referenced by current `matches`, plus mentors
with a `mentorAssignments` record or a mentee profile selection. `adminMentors`
provides names and emails; it is a retained directory, not the active roster.
The importer replaces only the affected mentees' matches and upserts mentor
metadata, so older directory entries intentionally remain. No mentor cleanup or
migration is needed. Refresh the Admin Panel after importing matches.

Each dashboard refresh reads matches once and reuses that snapshot for Top 3
and reason details. Successful removals update both caches and the displayed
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

## Replace matches by mentee email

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

The summary gives the path to any credentials CSV under the Git-ignored
`private/import-*` directory. The CSV and pending recovery files are restricted
to the local user. Keep the same local directory and rerun the same workbook
after a partial failure. Pending credentials are written before requesting Auth
creation and recovered only when the UID matches. Local export records coordinate
concurrent runs and retries. Keep those records in the output directory even
after removing a credentials CSV. A retry can finish an interrupted export
using its original filename, and the summary lists any CSVs it publishes.
Once the CSV is durable, the pending credential record is removed. Keep the
CSV secure and remove it when it is no longer needed.

## Reset passwords for a credentials CSV

Run from the repository root. The script uses only Firebase Authentication.
It verifies every distinct normalized email before resetting any password.
The input's password column is ignored. Optional name and cohort values are
copied from the first row for each email. For an email with a spreadsheet
escape prefix, enter its exact address in the input CSV.

```sh
# Validate CSV structure and emails offline.
node scripts/reset-passwords.mjs /path/to/credentials.csv --dry-run

# With a seeded local Auth emulator, verify accounts without resetting them.
FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 GCLOUD_PROJECT=demo-mentor-reset \
  node scripts/reset-passwords.mjs /path/to/test-credentials.csv --dry-run

# With the same local Auth emulator, reset the listed test accounts.
FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099 GCLOUD_PROJECT=demo-mentor-reset \
  node scripts/reset-passwords.mjs /path/to/test-credentials.csv

npm run test:reset-passwords
```

After approval for a live reset, unset both Firebase emulator host variables
and add `--live`. Add both `--live` and `--dry-run` for read-only account
verification. The configured Admin credential must match `.firebaserc` and
have permission to read and update Auth users.

The final CSV is written under the Git-ignored `private/reset-*` directory
once all targets have succeeded. After a partial failure, rerun with the same
unmodified input file, Firebase target, and local directory. The script skips
confirmed updates and retries uncertain updates with the same prepared
passwords. It rejects an Auth account that changed UIDs between runs. Reusing
an already completed input is a no-op. Use the newly generated CSV as input
for a later rotation and avoid overlapping different batches for the same
accounts.
