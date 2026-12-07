# Configuration inventory: capacity (R68, MEASURED_IN_HARNESS; hosted behaviour HOSTED_UNVERIFIED)

Source of numbers: `tests/runtime/acceptance/12_inventory_capacity.test.ts` and `tests/support/scale/results/inventory_capacity.json` (virtual time, FakeJira latency assumed equal to the project-page latency, KVS limits from `platformLimits.ts`). Nothing here was measured on a hosted site.

The inventory read is RESUMABLE: `ft_collectInventory_v1` reads at most 40 pages (50 fields each) per call, stores the entries as the next chunks of the dataset (existing sharded-evidence packer, create-only), then writes a create-only checkpoint. The caller repeats the call with the same `clientRequestId` while the status is IN_PROGRESS or WAITING_QUOTA; the last call saves the snapshot. A repeated step reads the same pages and writes byte-identical chunks (equal replay); two concurrent calls on one step give one winner and one retryable CONFLICT; a 429 pauses as WAITING_QUOTA with the Retry-After; three consecutive HTTP failures close the list as PARTIAL with the reason; a tampered checkpoint is refused.

| Field catalogue (stands for) | Invocations | Longest invocation | Total virtual time | Result |
|---|---|---|---|---|
| 200 (small) | 1 | 1.3 s | 1.3 s | COMPLETE |
| 1,500 (medium) | 1 | 6.9 s | 6.9 s | COMPLETE |
| 5,000 (large) | 3 | 8.9 s | 22.5 s | COMPLETE |
| 12,000 (xl) | 6 | 9.2 s | 53.6 s | COMPLETE |

Every invocation stays well under the 26 s engineering target. Limits that remain: the list is capped at 30,000 fields (PAGE_LIMIT, PARTIAL); a step cut short by the 15 s budget on a slow Jira can differ from an earlier interrupted attempt of the same step, in which case the call is refused (chunk conflict, nothing corrupted) and the administrator starts a new request id; chunks expire after the 90-day raw-evidence TTL while version records last 365 days (older lists read RAW_EXPIRED).

What a HOSTED acceptance would need (none of it exists yet): (1) a hosted run of `field/search` as the administrator confirming that `screensCount`, `contextsCount` and `lastUsed` expansions are returned and the real page-size limit; (2) measured latency and points per page on a real large site (points cost of field pages is an ASSUMPTION); (3) the real Retry-After behaviour; (4) assistive-technology review of the review panel; (5) the scope set confirmed against the real calls (`read:jira-work`).

The queue and scheduler are not used by this read (it is administrator-driven; asApp access to these endpoints is UNVERIFIED), so no scheduled inventory exists. Group membership, licence counts, workflows, screens, schemes and field contexts remain NEEDS_NEW_SCOPE and are not built.
