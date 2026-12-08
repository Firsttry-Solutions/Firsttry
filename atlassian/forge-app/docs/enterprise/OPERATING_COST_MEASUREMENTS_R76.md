# Operating cost measurements (R76d)

Directive (owner R76 section 4): measure storage and compute usage and projected operating costs at small, medium and large installation workloads; keep local, CI, hosted, documented-platform and customer-observed evidence separate.

**Evidence classes in this document.** Every number in sections 2 to 5 is **LOCAL HARNESS** (FakeKvs / FakeJira / in-memory governance doubles, virtual time, harness latency constants, real code paths). **HOSTED: none** (no staging deployment was made; hosted invocation duration, memory, KVS billing metering and log volume are UNKNOWN). **CI**: the same tests run in CI and compare against the committed artifacts, which proves reproducibility, not hosted behaviour. **CUSTOMER-OBSERVED: none.** **DOCUMENTED-PLATFORM**: section 6 only.

Reproduce: `FT_SCALE_FULL=1 FT_WRITE_COST=1 npx vitest run tests/runtime/acceptance/32_operating_cost_pump.test.ts 33_operating_cost_ledger.test.ts 34_operating_cost_workflows.test.ts` writes `tests/support/scale/results/operating_cost_{pump,ledger,workflows}.json`; without `FT_WRITE_COST` the tests compare the committed artifacts (wall-clock fields excluded). `node tests/support/scale/operatingCostReport.mjs` derives the section 5 and 7 tables. Size classes are the harness classes (`tests/support/scale/classes.mts`): small 30 projects / 50 users, medium 300 / 1,000, large 3,000 / 10,000 (not the 50 / 500 / 5,000 of the directive's example; the classes are the existing pinned ones). `capacity_integrated.json` large and xl entries were stale (storedBytes +188 B) and are regenerated through `FT_WRITE_CAPACITY=1` (committed separately).

## 1. What is measured
The shipped scheduled handler (`enterprise/scheduled.handler`, production composition, every switch ON, licensed, opted in) with steps A, D, H, R, P, P.backfill, V, E, B, C; the administrator-started SHALLOW collection (UI continuation); dashboard read; evidence-pack export; remediation list; and the E/B ledger at about 1,000 and about 20,000 findings. Counters: KVS read/write operations (a transaction is one write operation), value bytes read and written, Jira calls and points, queue pushes, serialized response bytes, virtual invocation ms (harness constants, not hosted), harness wall ms (CPU of the simulation, in the JSON only).

## 2. Pump invocation distribution (LOCAL HARNESS; `operating_cost_pump.json`)
Reads / writes / bytes read / bytes written; virtual ms. Jira calls are 0 and queue pushes 0 in every pump row.

| Pump state | small | medium | large |
|---|---|---|---|
| Not opted in, first of day (plans retention sweep) | 20 / 3 / 0 B / 517 B; 460 ms | same | same |
| Not opted in, steady | 7 / 0 / 378 B / 0; 140 ms | same | same |
| Opted in, first, no evidence | 29 / 8 / 674 B / 8,941 B; 740 ms | same | same |
| First pump after the first committed evidence (E, B, V, D, C do first work) | 38 / 9 / 22.8 KB / 2.7 KB; 940 ms | 43 / 9 / 86.9 KB / 2.7 KB; 1,040 ms | 109 / 9 / 712.8 KB / 2.7 KB; 2,360 ms |
| First pump after the second evidence (comparison with run 1) | 54 / 10 / 38.9 KB / 1.5 KB; 1,280 ms | 64 / 10 / 167.1 KB / 1.5 KB; 1,480 ms | 188 / 10 / 1.41 MB / 1.5 KB; 3,960 ms |
| Steady idle, opted in, licensed | 28 / 2 / 18.3 KB / 139 B; 600 ms | 28 / 2 / 18.4 KB / 139 B | 28 / 2 / 18.4 KB / 139 B |
| 25 h later (daily retention sweep due) | 41 / 7 / 19.5 KB / 1.9 KB; 960 ms | same | same |
| Weekly briefing pump | 65 / 29 / 38.2 KB / 16.9 KB; 1,880 ms | 65 / 29 / 86.1 KB / 17.0 KB | 96 / 27 / 571 KB / 16.3 KB; 2,460 ms |

Collection (administrator-started SHALLOW job, totals over its invocations; the scheduled path through the queue is in `capacity_integrated.json`): small 49 / 23 / 61.5 KB / 29.4 KB, 4 Jira calls (163 points), 1 invocation; medium 106 / 56 / 357 KB / 136 KB, 34 Jira calls (2,628 points), 2 invocations (longest 7.6 s); large 639 / 343 / 3.16 MB / 1.15 MB, 325 Jira calls (26,265 points), 10 invocations (longest 15.1 s). Stored footprint after two runs (governance namespace): 37 KB / 165 KB / 1.41 MB.

Steady state is size-independent (28 reads, about 18 KB, 2 writes): the pump does not scan evidence when nothing is due. Cost grows with evidence size only on the pump that first sees new evidence (E reads the stored descriptors) and on the weekly briefing.

## 3. Customer workflows (LOCAL HARNESS; `operating_cost_workflows.json`)
| Workflow | Reads / writes | Bytes read / written | Jira calls | Response bytes | Virtual ms |
|---|---|---|---|---|---|
| Dashboard read, small / medium | 7 / 0 | 55.1 KB / 47.9 KB read | 1 | 20.6 KB / 10.5 KB | 290 |
| Evidence-pack export, small / medium | 3 / 0 | 99.8 KB / 87.1 KB read | 1 | 273 KB / 243 KB | 210 |
| Legacy single-invocation review (RUN_ACCESS_REVIEW), small / medium | 10 / 5 | 49.2 KB / 42.9 KB read; 53.7 KB / 46.7 KB written | 202 / 1,036 | 795 | 5.6 s / 23.2 s (the 25 s UI limit is near at medium) |
| Legacy review, large | 9 / 4 | 0 / 644 B | 10,326 | 392 | 222.7 s async; UI KILLED_TIMEOUT at 25 s; no snapshot stored (the job-based collection is the large-install path) |
| Remediation list, 20 / 300 / 990 items, page 1 (nothing linked) | 48 / 59 / 87 | 14.5 / 49.0 / 134.1 KB read | 5 search (1 batched) + 2 project-key reads | 13.0 KB (all sizes) | harness CPU 19 / 27 / 49 ms |
| Remediation list page 1 with 8 rows linked | 36 / 47 / 75 | 18.8 / 53.2 / 138.3 KB | 8 direct reads | 14.4 KB | 10 / 22 / 42 ms |
| Linking the 8 rows (8 discoveries) | 56 / 56 / 56, 24 writes | 36.5 / 123.9 / 339.2 KB read | 16 search + 16 reads | n/a | n/a |

The remediation list matches the R76 index measurement (reads 47 / 58 / 86 there; here 48 / 59 / 87 because the harness now also counts one listing). Existing LOCAL HARNESS artifacts for inventory, user-groups and full-admin workflows (`inventory_capacity.json`, `user_groups_capacity.json`, `full_admin_capacity.json`) are not re-run here; full-admin large needs 18,103 Jira calls and 45 virtual hours, xl ends with `projectRoles` unfinished.

## 4. Exception ledger at scale (LOCAL HARNESS; `operating_cost_ledger.json`; descriptor injected, as in `28_system_governance_pump`)
Each project carries 3 findings (two "anyone" rules plus one any-logged-in rule).

| Findings | First application | One later observation (unchanged findings) | Steady pump | Weekly briefing pump | Ledger bytes stored |
|---|---|---|---|---|---|
| 999 | 5 pumps; per pump 128-143 writes, 0.36-0.53 MB written | 5 pumps; 1.94 MB read, 1.44 MB written; commit pump 14.4 s virtual | 14 / 2 / 9.0 KB / 139 B | 288 reads, 717 KB read | 1.28 MB (1.68 MB after run 2, older run awaits GC) |
| 19,998 | 5 pumps; per pump about 137-143 writes, 5.65-6.06 MB written (23.4 MB total) | 5 pumps; 21.7 MB read, 15.5 MB written; commit pump 406 reads, 12.5 MB read, 14.9 s virtual | 14 / 2 / 9.0 KB / 139 B | 293 reads, 11.8 MB read | 22.7 MB (28.5 MB after run 2) |
| 20,001 (over cap) | E refuses permanently: `LEDGER_INVALID:TOO_MANY_FINDINGS`; every hourly pump repeats 25 reads, 5 writes, about 0.9 s harness CPU | n/a | n/a | n/a | 5.5 KB |

## 5. Monthly projections (LOCAL HARNESS counters x DOCUMENTED prices)
Method: 720 pumps per month (24 x 30), of which per collection one is the "first pump after new evidence" (row 2nd-evidence), 30 are the 25 h daily row, 4.29 are weekly briefing pumps, the rest steady idle; collection per run from the admin SHALLOW measurement (reads and writes) and compute = invocations x longest invocation x 0.5 GB (upper bound) from `capacity_integrated.json`; pump compute = pumps x duration parameter x 0.5 GB. Daily = 30 runs, weekly = 4.29 runs per month. Bytes written = stored value bytes (hosted write metering basis NOT STATED by Atlassian).

### Monthly projection per installation (opted in, licensed, all switches ON; overage rates, i.e. as if no free allowance)

| Size | Collection cadence | KVS read GB | KVS write GB | Compute GB-s at pump 0.5 / 2 / 10 s | USD per install per month at 0.5 / 2 / 10 s | Installs that fit the pooled 200,000 GB-s at 0.5 / 2 / 10 s | Installs that fit the pooled 0.1 GB writes |
|---|---|---|---|---|---|---|---|
| small | daily | 0.0158 | 1.1e-3 | 341 / 881 / 3761 | $0.01 / $0.02 / $0.10 | 587 / 227 / 53 | 87 |
| small | weekly | 0.0137 | 3.6e-4 | 203 / 743 / 3623 | $6.2e-3 / $0.02 / $0.09 | 985 / 269 / 55 | 279 |
| medium | daily | 0.0288 | 4.4e-3 | 744 / 1284 / 4164 | $0.02 / $0.04 / $0.11 | 268 / 155 / 48 | 23 |
| medium | weekly | 0.0157 | 8.2e-4 | 261 / 801 / 3681 | $8.3e-3 / $0.02 / $0.09 | 767 / 249 / 54 | 122 |
| large | daily | 0.1525 | 0.0347 | 7443 / 7983 / 10863 | $0.23 / $0.25 / $0.32 | 26 / 25 / 18 | 3 |
| large | weekly | 0.0352 | 5.1e-3 | 1218 / 1758 / 4638 | $0.04 / $0.05 / $0.12 | 164 / 113 / 43 | 19 |

Not opted in (essential maintenance only, steady): 7 reads and 378 B per pump, 0 writes: 2.7e-4 GB reads/month; compute 180 / 720 / 3600 GB-s at 0.5 / 2 / 10 s; USD $4.5e-3 / $0.018 / $0.090.

### Exception-ledger-heavy installation (E step, injected findings; daily evidence, one new observation per day)

| Findings | Ledger entries | Pumps to apply a new observation | Bytes read per observation | Bytes written per observation | Weekly briefing pump bytes read | Added KVS read GB / write GB per month (daily) | Added USD per month |
|---|---|---|---|---|---|---|---|
| 999 | 999 | 5 | 1935985 | 1439269 | 716784 | 0.061 / 0.043 | $0.05 |
| 19998 | 19998 | 5 | 21668842 | 15473776 | 11821596 | 0.701 / 0.464 | $0.54 |


Reading: at 0.5 s per pump the monthly cost per install is about USD 0.006 to 0.23 at overage rates; at 10 s per pump about USD 0.09 to 0.32. The dominant term for small and medium is the pump compute: 720 pumps run for EVERY installation, opted in or not, and the pump duration is the only unmeasured input. At 10 s the pooled 200,000 GB-s allowance is exhausted by about 48-55 installations; at 0.5 s by about 260-980. Write volume (0.1 GB pooled) is exhausted by about 23-87 daily-collecting small/medium installs and about 3 large ones; the allowance is pooled across the app (plain reading; the Developer Space billing page wording is unresolved). Unknown: how many installs, which sizes, the cadence mix.

## 6. DOCUMENTED-PLATFORM (fetched read-only 2026-12-08)
https://developer.atlassian.com/platform/forge/forge-platform-pricing/ ("Last updated Nov 17, 2026"): Functions duration 200,000 GB-s free, USD 0.000025 per GB-s; KVS reads 0.1 GB free, USD 0.055/GB; KVS writes 0.1 GB free, USD 1.090/GB; Logs writes 1 GB free, USD 1.005/GB. Allowance "per app, per month". Empty KVS reads count 1 KB; non-empty reads by actual size; rounding and write metering basis not stated. No separate custom-entity-store row (UNKNOWN whether entities bill as KVS; assumed so). Storage-at-rest is not listed as a KVS price (UNKNOWN whether it is billed). First five sandboxes per production site exempt. Function memory default 0.5 GB (earlier r72 reading, not re-fetched). Limits used by the harness are in `PLATFORM_LIMITS` with DOC or ASSUMPTION provenance (25 s UI, 900 s async, 4 MB transaction, 240 KiB value, 5 MB response; the pump's own budget is 55 s).

## 7. Concerns found (LOCAL HARNESS reproduction)
1. **Idle pump writes the lease every hour once any job record exists.** Steady idle opted-in pump: 2 writes (entity `ftlock:scan`, 139 B) per pump from step A (`pumpMaintenance.ts` `A.reconcileDrafts`: acquires and releases the lease whenever the job family is non-empty). `24_idle_pump_budget` pins 0 idle writes but does not mock `@forge/kvs` for the lease, so the budget does not count them. Cost is negligible in bytes (0.2 MB/month) but it is 1,440 write operations and a hot key per month per install, and the documented idle budget is wrong for installs that have any job record. Not fixed (product change; needs an owner-approved idle precheck). Reproduce: `32_operating_cost_pump`, `pumpIdleSteady.kvsWrites = 2`.
2. **E refuses above 20,000 findings per observation, permanently** (`MAX_OBSERVED_FINDINGS`): 20,001 findings give `LEDGER_INVALID:TOO_MANY_FINDINGS` every hour, no partial ledger, 25 reads and 5 writes each pump. Fail-closed by design, but there is no degraded mode or administrator-visible reason beyond the step failure. Reachable: 6,667 exposed projects.
3. **Ledger write amplification**: about 1.1 KB stored per finding (22.7 MB at 20k) and each new observation rewrites the bucket set (15.5 MB written, 21.7 MB read over 5 pumps at 20k); the commit pump takes 14.9 s virtual (27 percent of the 55 s pump budget). Daily evidence at 20k findings adds about 0.46 GB writes and 0.70 GB reads per month (about USD 0.54 at overage). Older run buckets stay until GC (100 deletes per invocation).
4. **Weekly briefing reads the whole actionable ledger inside a pump**: 11.8 MB, 293 reads at 20k. The same reader (`readExceptionsView`) returns RESPONSE_TOO_LARGE (over 5 MB) as a 25 s UI invocation at 20k (0.68 MB at 999); only the briefing step calls it today, so no customer surface breaks, but any future UI use must paginate.
5. Large legacy single-invocation review does not complete in 25 s and stores no snapshot (known, job-based collection exists). Medium legacy review takes 23.2 s of 25 s virtual.
6. xl pump distribution not measured (admin collection does not terminate in the UI path); xl collection numbers are in `capacity_integrated.json`.
Not found: no step grows with total installation size on an idle pump; the steady pump is flat (28 reads, 18 KB) from small to large.

## 8. What the hosted measurement must replace (needs owner-approved staging deployment; synthetic data; staging usage is billable)
Replace the pump duration parameter first (0.5 / 2 / 10 s above). Per item, record exact SHA and window:
1. Forge developer console, Usage and costs (or the app usage API) before and after a 24 h window: function duration GB-s, KVS reads and writes GB, logs GB, per function key.
2. Invocation metrics for the pump function key: duration p50/p95/max, cold versus warm, memory, per state of section 2 (not opted in, opted in idle, after evidence, weekly briefing); at least 10 runs each.
3. Collection per size on a staging site of the class volumes: per invocation duration, count, queue deliveries, Jira points and 429s; KVS counts and bytes.
4. UI resolvers: dashboard, export, remediation list at 20 / 300 / about 990 items (procedure in REMEDIATION_LIST_MEASUREMENTS.md), gadget load.
5. Ledger: build 1,000 and 20,000 findings through real evidence once real coverage descriptors exist; measure E commit pump duration and bytes.
6. Questions to settle from the data: are entity-store operations billed as KVS; is the lease write billed; reads by returned bytes (1 KB empty minimum); is storage-at-rest billed; allowance pooled per app or per developer space; log volume per pump.
Stop rule: if any 24 h window exceeds 10 percent of a monthly allowance, stop and report.

## 9. UNVERIFIED
Everything in sections 2 to 5 and 7 is local harness; hosted duration, memory, billing metering (including write bytes), log volume, install mix, cadence mix and real finding volumes are UNKNOWN. Harness latency constants (20 ms-class per KVS operation) drive the virtual ms and are not hosted measurements. Forge price changes are announced at least 3 months ahead (r72).
