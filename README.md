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

Each dashboard refresh reads matches once and reuses that snapshot for Top 5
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
