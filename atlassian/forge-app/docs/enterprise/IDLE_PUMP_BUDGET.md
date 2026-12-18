# Idle hourly pump: storage operations and budget (R68)

Trigger: the hosted idle pump of the deployed candidate took 2 to 4 seconds (Forge metric bucket (2,4] s). This file lists what the pump reads and writes from source, the harness measurement before and after the change, and the pinned budget (`tests/runtime/acceptance/24_idle_pump_budget.test.ts`). Harness numbers are storage operation counts and bytes, not seconds: the hosted time is not reproduced here.

## What the pump does (source: `src/enterprise/scheduled.ts`, `src/infra/enterprise/scheduleRuntime.ts`, `src/infra/enterprise/pumpMaintenance.ts`)
1. Building the handler performs no storage operation (ports and runtime objects only).
2. `getFlags`: one entity read. Collection switched off, or scheduled collection not opted in (the default): return here. This state costs exactly one entity read, no write, no Jira call, no queue push.
3. Opted in: licence check (no storage), `deletionInProgress` (one key read), `listActiveJobs` (one entity query), expiry of overdue jobs (a read and a transaction per overdue job only), `healControl` (one entity read), then maintenance:
   - A reconcile drafts: one listing of the job family and one read per job record.
   - D expire exceptions and D re-evaluation: one campaign head listing each; with no campaign nothing else is read (R68: the job family is no longer scanned and no run is probed when there is no review item).
   - C advance recurrences: one campaign head listing; with no campaign the newest evidence is no longer materialised (R68).
   - Ledger upkeep: one listing of the schedule ledger heads, then only the heads that exist (R68; it used to read twelve lookback heads twice, found or not).
   - Admitting a due slot (writes, a queue push) happens only when a slot is due; that is work, not idle.

## Measured in the harness (small tenant, three committed sharded runs, scheduled collection on, nothing due, no campaign)
| State | Reads | Writes | Bytes read | Notes |
|---|---|---|---|---|
| Not opted in (before and after) | 1 | 0 | 0 | one entity read |
| Idle, opted in, before this change (candidate 2 code) | 126 to 130 | 0 | 121 to 127 KB | every committed run probed (manifests, run manifests), twelve ledger heads read twice, newest evidence materialised |
| Idle, opted in, after | 23 | 0 | 17.6 KB | job records, schedule heads that exist, no manifest, run manifest or chunk read |
| Opted in, nothing yet collected, before | 37 | 4 | 0.3 KB | the first pump admits the due slot (writes) |
| Same, after | 11 | 4 | 0.3 KB | |
Candidate 1 (449c518c) was not measured separately; its re-evaluation step found no run and skipped, but it scanned the job family and read every ledger head as well.

## Pinned budget (fails when the idle path gets heavier)
Not opted in: exactly one entity read. Opted in and idle with three runs: at most 30 reads, no write, no Jira call, no queue push, at most 25 KB read, and no manifest, run manifest or chunk key read; with six runs at most 12 more reads and 40 KB. Adding a run costs about three small job-record reads (two scans of the job family): the remaining linear part, accepted because the records are small.

## What this does not explain
If the hosted pump was NOT opted in, it performed one entity read, so the 2 to 4 seconds are not storage: the likely causes are cold start and module load of the handler bundle (UNVERIFIED). The next hosted observation is the pump's duration with scheduled collection off versus on, and the cold-start share (invocation log timestamps). No bundle change is made without that observation.

## Correctness review of the optimisation (candidate 4 work)
Test `tests/runtime/acceptance/26_pump_cache_correctness.test.ts` checks that no early exit or cache skips real work. Findings:
- The campaign guard is sound: review items are enumerated only through campaign heads (`nextItemIds`), so no head means no item. A campaign created between two pumps is seen by the next pump (re-evaluation scans it, the recurrence step examines it), and an exception that falls due is expired by the pump.
- Hole found and fixed at root cause: the latest-committed-run lookup probed only the three newest sharded runs, so three runs with unreadable manifests hid an older readable run. It now probes newest first until one is readable. The test fails without the fix.
- Disclosure regression found and fixed: reading only the newest readable runs stopped flagging an unreadable OLDER run in the history reader (`historyTruncated`). The history reader now probes the rest only to report that flag (`exhaustive`); the idle pump and the single-run readers do not.
- RunLedger cache scope: per instance, created once per pump invocation. An append through the instance invalidates the slot and extends the head set; a new instance (the next invocation) reads the stored heads. A head written by a different instance during the SAME invocation would not be seen; that cannot happen under the pump lease and is not exercised.
- Gating (kill switch, opt-in) is decided before any maintenance. Step A (reconcile drafts) is untouched and runs every pump; end-to-end recovery of an interrupted draft through the pump is not exercised here (covered at service level by `publicationService.test.ts`).

## Governance-by-exception ledger step (R72, NOT wired)
When the ledger step is wired after step D, its idle cost is `ledgerStatus`: 2 reads, about 105 bytes, no write (measured in the harness, tests/domain/enterprise/exceptions/ledgerPersistence.test.ts); `collectGarbage` adds 4 to 8 reads (plus one 75 KB manifest read while an older manifest remains) and only runs when idle. Applying a new run is bounded by `maxBucketsPerInvocation` (64): at most 64+12 reads and 2x64+8+100 writes per invocation, at least a minute apart for 20,000 findings (KVS units). Details and measurements: GOVERNANCE_BY_EXCEPTION.md.
