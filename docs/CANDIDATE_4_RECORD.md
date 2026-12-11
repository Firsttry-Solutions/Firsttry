# Candidate 4 record (work in progress, integration-r67)

Candidate 3 (36af21ae) is frozen and unchanged. This file records what changed after it. Nothing is deployed; no manifest change and no new OAuth scope (scopes stay `read:jira-user`, `read:jira-work`, `storage:app`).

## What changed
- Idle-pump correctness review (tests `26_pump_cache_correctness`): one hole fixed (the latest-committed-run lookup probed only three sharded runs, so unreadable newest runs hid an older readable one) and one disclosure regression fixed (an unreadable older run was no longer flagged by the history reader). Campaign creation between pumps, recurrence advance, exception expiry, newest-run detection, RunLedger cache invalidation and gating are covered. Details: `atlassian/forge-app/docs/enterprise/IDLE_PUMP_BUDGET.md`.
- Permission proposals rewritten from the machine-extracted OpenAPI scope sets (43 endpoints): every endpoint with its complete classic and granular set, five release packages with computed unions (3, 2, 3, 11, 5 and 2 scopes; 21 distinct across all) and exact manifest diffs, granular read scopes only, Beta and experimental endpoints flagged, boards still UNVERIFIED. Docs only: nothing is requested.
- Inventory drift quality: a changed issue type hierarchy level or sub-task flag was reported under another section's attribute name, and a changed permission scheme project count was not detected at all; both are fixed and the change display now lists changed groups, issue types and schemes.

## Tests run (local)
See the commit messages for counts from the runs actually made. Limits: hosted behaviour of everything here is UNVERIFIED; forge lint is run by the coordinator.
