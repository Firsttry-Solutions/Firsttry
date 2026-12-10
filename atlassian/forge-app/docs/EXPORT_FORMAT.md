# Export Format and Schema

Verified against the code in this tree on 2026-11-29. The export is produced by a Jira administrator from the gadget for the stored access-review record. Earlier text that described JSON/PDF exports of a "proof-of-life report", `export_schema_version: v1` and compatibility commitments did not describe this export.

What the export is
- A ZIP archive generated in memory and returned to the browser as a download; it is not stored by the app (a small metadata record of the export is stored).
- The ZIP contains the stored scan record as JSON, a labelled heuristic access report and risk summary (JSON), a manifest and a schema-version file, and report/verification files whose content is under revision. Do not rely on a PDF or verification script in the ZIP as evidence until this document is updated to describe them.

What the contents show
- The counts, the (up to 10) members of `jira-administrators`, the (up to 10) keys of projects flagged "public", and heuristic indications, as they were when the scan ran. Completeness is PARTIAL and the risk tier is UNKNOWN.

What the contents do not show
- Permission schemes, project roles, other groups, external or guest status, public exposure, any compliance control, or history.
- Integrity values are content digests computed and stored by the app. The export is not tamper-evident or signed.

Versioning
- The ZIP carries a schema-version file. No compatibility commitment is made by this document.
