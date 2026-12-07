# Configuration inventory: capacity feasibility (R68, MEASURED_IN_HARNESS; hosted behaviour HOSTED_UNVERIFIED)

Source of numbers: `tests/runtime/acceptance/12_inventory_capacity.test.ts` and `tests/support/scale/results/inventory_capacity.json` (virtual time, FakeJira latency assumed equal to the project-page latency, KVS limits from `platformLimits.ts`). Nothing here was measured on a hosted site.

| Field catalogue (stands for) | Pages read | Virtual time | KVS writes | Chunks | Result |
|---|---|---|---|---|---|
| 200 (small) | 5 | 1.2 s | 3 | 1 | COMPLETE |
| 1,500 (medium) | 31 | 6.9 s | 3 | 1 | COMPLETE |
| 5,000 (large) | 69 | 15.3 s | 5 | 3 | PARTIAL, TIME_BUDGET (about 3,400 fields read) |
| 12,000 (xl) | 69 | 15.3 s | 5 | 3 | PARTIAL, TIME_BUDGET |

Findings: storage is not the limit (lists are stored as 192 KiB chunks in the existing sharded format, no rejected write, largest value under the 240 KiB budget). The limit is the single administrator invocation: `ft_collectInventory_v1` reads in one call with a 15 s soft budget (50 fields per page), so a catalogue above about 3,400 fields is stored as a PARTIAL snapshot and says so; a diff against it is NOT_COMPARABLE. Large and xl sites therefore need a resumable (checkpointed) inventory collection like the run plane before they can be called supported.

What a hosted acceptance would need (none of it exists yet): (1) a hosted run of `field/search` as the administrator confirming that `screensCount`, `contextsCount` and `lastUsed` expansions are returned and the real page size limit; (2) measured latency and points per page on a real large site; (3) a decision on resumable collection and on the 90-day chunk TTL versus the 365-day record TTL; (4) assistive-technology review of the review panel; (5) the unchanged scope set confirmed against the real calls (`read:jira-work`).

Group membership, licence counts, workflows, screens, schemes and field contexts remain NEEDS_NEW_SCOPE and are not built.
