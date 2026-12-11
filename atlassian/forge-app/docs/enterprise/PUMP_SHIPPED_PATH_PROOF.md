# Pump shipped-path proof (R76 item 11)

Status: SOURCE-level proof. The shipped export is entered, the real adapters are used, the platform SDK is the harness double. NOT hosted. Test: `tests/runtime/acceptance/30_pump_shipped_path.test.ts`.

## What "shipped path" means here
`manifest.yml` `scheduledTrigger ft-collection-pump` -> function `ft-collection-pump-fn` -> `enterprise/scheduled.handler` -> `createScheduledHandler(forgeCollectionPorts, productionMaintenance)` -> `runScheduledPump` -> `runPumpMaintenance`. The test calls that exported `handler` itself. Real: `forgeCollectionPorts`, `buildEnterpriseRuntime`/`createForgeKvStore` (plain KVS + `ftjob` + `ftgov` cell port), `createForgeGovernanceStore`, `createCampaignKv`, `createSystemAuthority` + sealer, entitlement gate. Replaced: `@forge/kvs` (harness FakeKvs: query/list pagination and cursors, entity get/set/transact with conditions, TTL, kill/fail injection, plus the harness entity-query shim), `@forge/api` (fake Jira), `@forge/events` (push counter; the consumer is not driven). R76 change: `scheduled.ts` bound its production modules with lazy `require`, which cannot be entered outside the Forge bundler; they are now static imports (no behaviour change).

## Capability table
| Step | System capability (checked in `step()` BEFORE the step runs, against the sealed per-invocation context) | Tier | On licence lapse |
|---|---|---|---|
| A reconcileDrafts | SYSTEM_RECONCILE_DRAFTS | FREE FLOOR | runs |
| D expireDueExceptions | SYSTEM_EXPIRE_EXCEPTIONS | FREE FLOOR | runs |
| H reconcileRemediationHistory | SYSTEM_RECONCILE_REMEDIATION_HISTORY | FREE FLOOR | runs |
| D reevaluateAfterCollection | SYSTEM_REEVALUATE | PAID | SKIPPED `LICENCE_NOT_ACTIVE` (nothing read or written) |
| V recordObservedVerification | SYSTEM_RECORD_OBSERVED_VERIFICATION | PAID | SKIPPED |
| E evaluateExceptions | SYSTEM_EVALUATE_EXCEPTIONS | PAID | SKIPPED |
| B generateBriefings | SYSTEM_GENERATE_BRIEFINGS | PAID | SKIPPED |
| C advanceDueRecurrences | SYSTEM_ADVANCE_RECURRENCE | PAID | SKIPPED |
| (collection driver, not a maintenance step) | SYSTEM_COLLECT_SCHEDULED | PAID | no collection admitted, no Jira call, one `SKIPPED_UNLICENSED` ledger entry per day |

The table is code: `PUMP_STEP_TIERS` in `pumpMaintenance.ts`; the test asserts the shipped authority was asked exactly these capabilities, once each, and that each step ran (DONE/SKIPPED, none FAILED, none denied).
Erasure completion and deletion are not pump steps today (they are resolver-driven resumable tools in other lanes' ownership). Any such step added later must register in `PUMP_STEP_TIERS` as FREE_FLOOR; no second scheduler and no unrestricted identity are needed.

## Licence lapse (defect found and fixed)
Before: `runScheduledPump` returned `UNLICENSED` BEFORE maintenance, so history reconciliation (integrity) stopped at lapse. Now: on lapse the pump writes its one daily skipped entry, then runs maintenance with the lapsed state; `step()` skips every PAID step and runs FREE_FLOOR steps. Tested active -> expired -> inactive -> no licence object (UNKNOWN) -> reactivated: the history of a ledger written during the lapse was anchored (4/4), zero Jira calls, no paid step DONE, paid steps resume on reactivation. Unchanged by decision: NOT_OPTED_IN and the kill switch still stop everything (idle budget `24_idle_pump_budget`: 1 read); DELETION_IN_PROGRESS stops everything. DECISION NEEDED: should free-floor integrity steps also run for an installation that never opted in to scheduled collection? (Default off preserves the current idle budget.)

## Enumeration result
Method: seed, through the real writers/adapters, 70 `rdl:` ledgers (more than one history page of 25 and one index page), 30 decision cells, a decision head, a plain campaign head, a plain briefing marker, an ACTOR_LINK, and one subject with 260 events (head + continuation segment `head:remediation:<subject>-s1`). Compare the key set of storage (plain KVS + `ftgov` entity) with the union of listing every registered family prefix through `createForgeKvStore`: missing = 0, invented = 0. Then run `reconcileHistoryStep` repeatedly and record the `rdl:` keys it reads: all 70 visited within <= 8 pumps; all anchored; the rolled-over subject has 2 segments.
GAP FOUND AND FIXED (root cause): the governance-cell listing paged the whole `by-family` index and filtered by prefix afterwards. A page could hold zero keys of the requested family while carrying a cursor; the history step's idle probe (`list(prefix, null, 1)`) read that as "no ledgers" and returned, so on any installation whose first governance cells by key were not `rdl:` the history pump never ran. Fix: the listing derives the family from the prefix (`familyForKey(prefix + '0')`, as the writer does) and narrows the index query with `equalTo(family)` (`GovernanceCellPort.listPage(cursor, n, family?)`, `deletionWiring`). Without the fix the new test fails (0 of 70 visited).
Not a gap but noted: a LEGACY plain-KVS key under `rdl:` would be listed but `governance.get` reads only the entity cell, so the step skips it silently (no evidence R72 ever wrote plain `rdl:` keys; UNVERIFIED). Segments and ACTOR_LINKs are reached by key from the head / record, never by enumeration of `rdl:`; they are covered by delete-all enumeration (asserted in the set comparison).

## Interruption and atomicity
Test: kill after EACH write (1..N, N = every write of the first shipped pump) with 2 ledgers of 30 unanchored events (more than one 23-event transaction). Every kill point converges, after resumed pumps, to the same records (identical ids, 30 each, ANCHORED, no orphan record cells) as an uninterrupted run. Assumptions, with status:
- 25 operations and 4 MB per transaction: DOCUMENTED (limits page `developer.atlassian.com/platform/forge/limits-kvs-ce`, fetched 2026-12-08). Code: `PLATFORM_LIMITS.kvsTxMaxOps = 25`.
- Each key once per transaction, all-or-nothing application, `TRANSACTION_CONDITION_FAILED` on a failed condition: modelled by the harness; the transaction reference page was not retrievable in this session: UNVERIFIED here (hosted).
- `.index('by-family').where(equalTo(family))` on an index that declares only a range attribute, and index query ordering/cursor behaviour: UNVERIFIED hosted (the same query shape is used for `ftjob` by-phase).
- Scheduled context carries `license` and `cloudId`: UNVERIFIED hosted (code treats absence as lapse).

## Limits of this proof
Harness SDK, fake clock (Date faked to the harness clock), no real latency/rate limits, queue consumer not driven, identity erasure and durable attribution verified by their own suites (`durable.test.ts`, `identityErasure.test.ts`), not re-proved here.

## HOSTED test procedure (acceptance package, exact)
1. Deploy the candidate to the staging site (owner approval), opt in scheduled collection, use a LICENSED install; do NOT edit the trigger interval (recreates triggers).
2. Seed through the app: >= 60 remediation ledgers (confirm links on 60 distinct findings) plus one subject with > 200 events (scripted confirm/reject cycles), plus >= 100 decision records so the by-family index holds other families first.
3. Create anchoring backlog: write 5 ledgers through the R74-format staging fixture (state without history) BEFORE the first pump, so the pump has to anchor them.
4. Wait for hourly pumps (<= 8). Read each pump's `maintenance` summary from the function logs (`forge logs`): expect H `scanned=25` pages advancing until every ledger is ANCHORED; record the number of pumps and the entity reads per pump.
5. Verify the family-narrowed index query works (no `ENTITY_QUERY` error in logs); if the platform rejects `where` on the `by-family` index, record the error text (fallback: unfiltered paging, which is the pre-R76 behaviour and restores the defect).
6. Lapse: change the licence on the test site (or use the Marketplace test licence expiry) to inactive; run two pumps; expect outcome UNLICENSED in the log with H DONE and E/B/V/C SKIPPED `LICENCE_NOT_ACTIVE`, zero Jira calls, one SKIPPED_UNLICENSED ledger entry for the day. Reactivate; expect E DONE on the next pump.
7. Interruption: set the function timeout window by running a pump while a bulk write is in flight is not controllable; instead observe any platform-killed invocation in logs (or invoke the web trigger test hook if approved) and confirm the next pump converges (history ANCHORED, no duplicate record ids) by reading the history through the export section.
8. Record: licence context field presence (`license`, `cloudId`) on the scheduled invocation, transaction error codes seen, per-pump KVS operation counts.

## R76 continuation D: switches and essential/optional split
`tests/runtime/acceptance/31_monitoring_switches.test.ts` enters through the same shipped `handler` (manifest `enterprise/scheduled.handler`) and proves: each of the five feature switches starts and stops its step (E and B by the real ledger and briefing writes, V and re-evaluation by real verification and regression in `29_auto_verification`); a never-opted-in installation makes zero Jira calls, creates no job or ledger record and pushes nothing while essential steps run (also on a lapsed licence and with the kill switch on); retention runs once per day; failure visibility, quota, pagination, fairness, backlog, lease, time-budget deferral, kill-after-each-write. Details and the tier/switch tables: SYSTEM_GOVERNANCE_PUMP.md (R76 continuation D). Order of steps in `maintenance` is now A, D.expire, H, R, then D.reevaluate, V, E, B, C.
