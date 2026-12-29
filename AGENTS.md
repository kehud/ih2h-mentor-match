# Repository instructions

Inspect relevant files and instructions before editing. Keep changes focused and avoid unrelated refactoring. Use direct file access only. Never run commands, tests, builds, deployments, migrations, commits or pushes. Provide verification commands for the user to run. Never change production data or security rules without explicit approval.

For [Mentor Platform 2.0](docs/MENTOR_PLATFORM_2.md), separate approved scope from proposals and deployed behavior. Minimize Firestore reads and writes. Update relevant tests and documentation with each implementation.

Maintain these root documents whenever a relevant product, technical, testing, or release change is made:

- [ROADMAP.md](ROADMAP.md) records version scope, approved features, and product constraints. Update it when an approved product decision changes scope or direction.
- [BACKLOG.md](BACKLOG.md) records feature, task, and sensor IDs, status, priority, dependencies, acceptance criteria, and open decisions. Keep IDs stable and never reuse them. Leave unapproved priorities, thresholds, and metric definitions as TBD.
- [CHANGELOG.md](CHANGELOG.md) records user-facing and operator capabilities. Cite repository evidence, name the tests and their scope, and record releases only when a deployment or release artifact establishes them. Distinguish Hosting, Firestore rules, and separately run operator tools.

Review these documents before changing matching, onboarding, administration, or relationship workflows. Update each affected document in the same change. Preserve the existing architecture and matching model when developing relationship features. Follow the roadmap constraints on reporting friction, meeting deduplication, mentor initiative, sensitive interventions, and Firebase free-tier compatibility.

## Architecture and migration documentation

Obtain explicit prior user approval before implementing any architecture or schema change. Approval of design documentation covers the documentation only.

V3 controls counterpart access. Before admin approval, mentees read their own safe recommendation snapshots and mentee views. A selected assignment alone does not authorize profile access. After approval, shareable workbook fields and consented contact may appear on canonical role profiles for the exact approved counterpart. Directional match reasons and areas stay in separate audience views. Raw intake and operational notes remain private. Pair-specific historical contact may remain in exact recipient disclosures. Use a verified preview and confirmation for trusted publication and preserve legacy consent and delivery evidence.

Before changing application architecture, Firestore schema or rules, imports, assignments, onboarding, invitations, or migration tooling, read all four living design documents:

- [System design](docs/SYSTEM_DESIGN.md)
- [Database schema and Excel contract](docs/DATABASE_SCHEMA.md)
- [Business logic and access boundaries](docs/BUSINESS_LOGIC.md)
- [Operational flows and migration runbook](docs/FLOWS.md)

Update the affected documents in the same change. Keep current behavior, approved target scope, and planned migration work distinguishable. Record contract changes, authorization effects, reconciliation evidence, and rollback implications. Keep credentials, raw intake, and live personal data out of source-controlled documentation.
