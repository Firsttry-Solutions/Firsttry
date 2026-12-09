# Candidate 3 record (work in progress, integration-r67)

Candidate 2 (79a1a5df) is frozen and unchanged. This file records what changed on `enterprise/integration-r67` after it. Nothing here is deployed, and no manifest change or new OAuth scope is included (scopes stay `read:jira-user`, `read:jira-work`, `storage:app`).

## What changed
- Idle scheduled pump: storage reads 130 -> 23 and bytes 127 KB -> 17.6 KB in the local harness (early exit with no campaign heads, one-scan latest committed run, RunLedger chain cache); budget pinned by `tests/runtime/acceptance/24_idle_pump_budget.test.ts`. Local evidence only. The hosted 2-4 s observation may be cold start or bundle load: UNVERIFIED.
- New read-only keys `ft_getConfigDocumentation_v1` (documentation of one saved inventory version, OBSERVED/PARTIAL/UNKNOWN per section, text and JSON, content hash) and `ft_searchInventory_v1` (name or id search over saved lists), with gadget controls; resolver count 74 -> 76.
- Permission proposals re-read from the published OpenAPI document (docs only, nothing requested): see `atlassian/forge-app/docs/enterprise/PERMISSION_PROPOSALS.md`. Boards, project role defaults, instance configuration and several granular tails are still not read or INCOMPLETE.

## Tests run (local)
Full vitest: 488 files passed, 1 skipped; 6475 tests passed, 16 skipped. `tsc --noEmit`: 74 errors, same set as before. npm audit (production): 0 vulnerabilities. No secret pattern found in changed files. Gadget-ui build succeeded.

## Limits
Hosted behaviour of all of the above is UNVERIFIED. Documentation and search cover the saved inventory version only; filters and dashboards are not in it. Workflows, screens, contexts and notification schemes are not read. forge lint is run by the coordinator.
