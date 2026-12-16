# Repository instructions

Maintain these root documents whenever a relevant product, technical, testing, or release change is made:

- [ROADMAP.md](ROADMAP.md) records version scope, approved features, and product constraints. Update it when an approved product decision changes scope or direction.
- [BACKLOG.md](BACKLOG.md) records feature, task, and sensor IDs, status, priority, dependencies, acceptance criteria, and open decisions. Keep IDs stable and never reuse them. Leave unapproved priorities, thresholds, and metric definitions as TBD.
- [CHANGELOG.md](CHANGELOG.md) records user-facing and operator capabilities. Cite repository evidence, name the tests and their scope, and record releases only when a deployment or release artifact establishes them. Distinguish Hosting, Firestore rules, and separately run operator tools.

Review these documents before changing matching, onboarding, administration, or relationship workflows. Update each affected document in the same change. Preserve the existing architecture and matching model when developing relationship features. Follow the roadmap constraints on reporting friction, meeting deduplication, mentor initiative, sensitive interventions, and Firebase free-tier compatibility.

## Architecture and migration documentation

Obtain explicit prior user approval before implementing any architecture or schema change. Approval of design documentation covers the documentation only.

The canonical profile disclosure policy is permanently approved. Shareable workbook profile fields may appear on canonical profiles, including mentee goals and cohort for the assigned mentor. Keep the existing passed-recommendation behavior. Both assigned participants may see each other’s consented email and phone, with no contact disclosure before assignment. Directional match reasons stay recipient-specific. Keep private intake, operational metadata and consent evidence outside counterpart-readable profile documents. Verified V2 fields use this standing audience approval. Require a fresh preview and confirmation without separate per-field approval files. Keep consent checks for legacy or pair-specific publication outside the V2 policy.

Before changing application architecture, Firestore schema or rules, imports, assignments, onboarding, invitations, or migration tooling, read all four living design documents:

- [System design](docs/SYSTEM_DESIGN.md)
- [Database schema and Excel contract](docs/DATABASE_SCHEMA.md)
- [Business logic and access boundaries](docs/BUSINESS_LOGIC.md)
- [Operational flows and migration runbook](docs/FLOWS.md)

Update the affected documents in the same change. Keep current behavior, approved target scope, and planned migration work distinguishable. Record contract changes, authorization effects, reconciliation evidence, and rollback implications. Keep credentials, raw intake, and live personal data out of source-controlled documentation.
