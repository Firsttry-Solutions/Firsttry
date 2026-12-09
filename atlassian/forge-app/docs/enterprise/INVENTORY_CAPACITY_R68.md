# Configuration inventory: capacity (R68, MEASURED_IN_HARNESS; hosted behaviour HOSTED_UNVERIFIED)

Source of numbers: `tests/runtime/acceptance/12_inventory_capacity.test.ts` and `tests/support/scale/results/inventory_capacity.json` (virtual time, FakeJira latency assumed equal to the project-page latency, KVS limits from `platformLimits.ts`). Nothing here was measured on a hosted site.

The inventory read is RESUMABLE: `ft_collectInventory_v1` reads at most 40 pages (50 fields each) per call, stores the entries as the next chunks of the dataset (existing sharded-evidence packer, create-only), then writes a create-only checkpoint. The caller repeats the call with the same `clientRequestId` while the status is IN_PROGRESS or WAITING_QUOTA; the last call saves the snapshot. A repeated step reads the same pages and writes byte-identical chunks (equal replay); two concurrent calls on one step give one winner and one retryable CONFLICT; a 429 pauses as WAITING_QUOTA with the Retry-After; three consecutive HTTP failures close the list as PARTIAL with the reason; a tampered checkpoint is refused.

| Class (fields, groups, issue types) | Invocations | Longest invocation | Total virtual time | Jira pages | KVS writes, chunks | Stored | Result |
|---|---|---|---|---|---|---|---|
| small (200, 50, 20) | 1 | 1.7 s | 1.8 s | 7 | 6, 3 | 31 KB | COMPLETE |
| medium (1,500, 500, 40) | 1 | 8.8 s | 9.0 s | 42 | 6, 3 | 211 KB | COMPLETE |
| large (5,000, 2,000, 80) | 3 | 11.5 s | 29.4 s | 142 | 12, 7 | 715 KB | COMPLETE |
| xl (12,000, 6,000, 150) | 9 | 15.2 s | 73.9 s | 362 | 28, 17 | 1.8 MB | COMPLETE |

Permission schemes section (from the newest FULL admin collection): small (4 projects) and medium (12 projects) COMPLETE in one inventory call, projects covered equal to projects collected. For large the FULL admin collection now completes (see below); for xl the FULL admin collection itself is NOT validated (see the capacity artifact `capacity_integrated.json`), so the schemes section is NOT measured there and would be PARTIAL or UNKNOWN. Group and issue-type sizes per class are an ASSUMPTION (groups about half the field count).

Every invocation stays under the 26 s engineering target (longest 15.2 s, xl). The lists are read one after the other (fields, trashed fields, groups, issue types), so a larger site needs more calls, not longer ones. Limits that remain: the list is capped at 30,000 fields (PAGE_LIMIT, PARTIAL); a step cut short by the 15 s budget on a slow Jira can differ from an earlier interrupted attempt of the same step, in which case the call is refused (chunk conflict, nothing corrupted) and the administrator starts a new request id; chunks expire after the 90-day raw-evidence TTL while version records last 365 days (older lists read RAW_EXPIRED).

What a HOSTED acceptance would need (none of it exists yet): (1) a hosted run of `field/search` as the administrator confirming that `screensCount`, `contextsCount` and `lastUsed` expansions are returned and the real page-size limit; (2) measured latency and points per page on a real large site (points cost of field pages is an ASSUMPTION); (3) the real Retry-After behaviour; (4) assistive-technology review of the review panel; (5) the scope set confirmed against the real calls (`read:jira-work`).

The queue and scheduler are not used by this read (it is administrator-driven; asApp access to these endpoints is UNVERIFIED), so no scheduled inventory exists. Group membership, licence counts, workflows, screens, schemes and field contexts remain NEEDS_NEW_SCOPE and are not built.

## Full admin collection at large and xl (R68; MEASURED_IN_HARNESS, virtual time)
Quota assumption, stated explicitly: the harness paces large and xl at 3,000 points per hour (policy.ts). That figure is an ASSUMPTION, not a measurement. The coordinator's reference is a 65,000 points per hour shared default pool per app; which tier FirstTry gets on a customer site is UNVERIFIED, and the hosted checklist area "Large-site pacing" records the observed value. Wall time scales inversely with the real cap.
Root cause of the earlier gap: the comparison of the administrator project listing with the app's listing was not checkpointed, so every pause for the hourly cap lost its progress (6,861 `project/search` calls for 3,000 projects). It is now resumable (scratch chunks keyed by the job, deleted on completion). FULL administrator jobs have a 7-day deadline and 200 waits (other jobs keep 24 h and 120).
Deadline reserve: a FULL administrator job that is still unfinished 3 hours before its deadline closes each unfinished dataset as FAILED(DEADLINE_RESERVE) and commits the sealed datasets as a PARTIAL run (state COMMITTED, reason PARTIAL_COMMITTED, never COMPLETE). For xl that leaves accounts, permission schemes, project-scheme mapping and projects; project roles are not included, so the effective access review stays NOT_AVAILABLE for that run (reason shown) while projects, accounts, schemes and hygiene are usable.
Cheaper call pattern: the per-project role list call is removed. Each role the project's scheme grants through is read directly by id (about 22 percent fewer points); a 404 is recorded as PROJECT_ROLE_MISSING for that project. Hosted semantics UNVERIFIED (checklist area "Role read by id"). No bulk endpoint for project permission schemes or role actors is used because none is verified under the current scopes.
Artifact: `tests/support/scale/results/full_admin_capacity.json` (test `19_full_admin_scale.test.ts`).
| class | outcome | resolver calls | virtual hours | Jira calls | points | longest UI call |
|---|---|---|---|---|---|---|
| medium | COMMITTED (PARTIAL_COMMITTED) | 27 | 4.2 | 1,511 | 11,522 | 16.1 s |
| large | COMMITTED (PARTIAL_COMMITTED) | 314 | 45.3 | 18,103 | 136,204 | 15.9 s |
| xl | COMMITTED (PARTIAL_COMMITTED) | 1080 | 165 | 62,046 | 497,251 | 16.4 s |
Every invocation stays under 26 s. Before this change: medium 6.2 h, large 62.1 h, xl PARTIAL(DEADLINE_EXCEEDED) with nothing saved.

## Filters, dashboards and project review (R68)
`ft_getSharingInventory_v1` reads `/rest/api/3/filter/search` (expand sharePermissions) and `/rest/api/3/dashboard/search` as the invoking administrator (read:jira-work, no new scope), up to 40 pages each, not stored. It keeps id, name and sharing scope only (no JQL, no owner identity). A list that stops early is PARTIAL with its reason. Visibility gap: only what this administrator can see; never "none exist"; use is not read so nothing is called unused. `ft_getProjectReview_v1 {key}` reads committed evidence only (0 Jira calls): scheme, browse and administer access, findings; workflows, screens, fields, notification schemes and group membership are listed as UNKNOWN. Hosted semantics of both endpoints are UNVERIFIED.
