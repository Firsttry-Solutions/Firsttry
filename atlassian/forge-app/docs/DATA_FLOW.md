# Data Flow (text diagram)

Verified against the code in this tree on 2026-11-29. Earlier versions of this document described scheduled ingestion pipelines, drift computation and "Phase-5/Phase-6 reports" as if they ran today; they do not.

Inputs
- Jira Cloud REST API through Forge `requestJira`, only when a Jira administrator runs an access review: `GET /rest/api/3/users/search`, `GET /rest/api/3/user/groups` (one call per user), `GET /rest/api/3/project/search`. The administrator-permission check calls `GET /rest/api/3/mypermissions?permissions=ADMINISTER` as the viewing user.
- The optional weekly snapshot function (off by default) reads project and field metadata.

Processing
- The scan counts users, active users and projects, looks up membership of the group `jira-administrators`, applies name/flag heuristics, and builds a record. User names and email addresses are read in memory; the stored record keeps counts and account IDs.
- The daily drift function does no Jira collection and records a failed run.

Storage
- The scan record, pointers to it, export metadata and configuration are stored in the app's Forge storage (tenant-scoped by the platform). No deletion job is active. See `DATA_RETENTION.md`.

Outputs / Exports
- The gadget shows the stored record. A Jira administrator can export it as a ZIP of report files (`EXPORT_FORMAT.md`).

External sharing
- None: the manifest declares no external permissions and the reachable code calls no external hosts (see `EXTERNAL_APIS.md`).

Text diagram

Jira Cloud (requestJira, administrator-triggered scan) --> Scan and heuristics (in memory) --> Forge Storage (stored record) --> Gadget view / administrator export (ZIP)
