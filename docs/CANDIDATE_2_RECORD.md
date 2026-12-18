# Candidate 2 record (pointer)

The full record (SHA lineage, what changed since candidate 1, known limits) is in `atlassian/forge-app/docs/enterprise/CANDIDATE_2_RECORD.md`.

This pointer exists because the CI Core workflow ignores changes under `atlassian/forge-app/docs/` while the Reviewer Demo Guard workflow runs only for changes under `docs/**`, `tools/**` or `atlassian/forge-app/docs/**`. A change under the repository `docs/` folder is the only documentation-only change that makes both exact-SHA workflows run. It changes no code, manifest, scope, dependency or workflow.
