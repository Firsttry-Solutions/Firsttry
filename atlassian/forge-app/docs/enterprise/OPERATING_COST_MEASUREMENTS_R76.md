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
| 20,001 (over cap; degraded mode) | top 20,000 by severity and exposure applied in 5 pumps, coverage PARTIAL with `FINDINGS_TRUNCATED:1`, the omitted scope is not evaluated (before the fix: permanent `TOO_MANY_FINDINGS`, 25 reads and 5 writes every hour) | see artifact | see artifact | see artifact | see artifact |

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
https://developer.atlassian.com/platform/forge/forge-platform-pricing/ ("Last updated Nov 17, 2026"): Functions duration 200,000 GB-s free, USD 0.000025 per GB-s; KVS reads 0.1 GB free, USD 0.055/GB; KVS writes 0.1 GB free, USD 1.090/GB; Logs writes 1 GB free, USD 1.005/GB. Allowance "per app, per month". Empty KVS reads count 1 KB; non-empty reads by actual size; rounding and write metering basis not stated. No separate custom-entity-store row (UNKNOWN whether entities bill as KVS; assumed so). Storage at rest is NOT a billed Forge resource: the optimise page says "KVS reads and writes are billed by data volume once you exceed the free tier" (reads and writes only; see section 10). First five sandboxes per production site exempt. Function memory default 0.5 GB (earlier r72 reading, not re-fetched). Limits used by the harness are in `PLATFORM_LIMITS` with DOC or ASSUMPTION provenance (25 s UI, 900 s async, 4 MB transaction, 240 KiB value, 5 MB response; the pump's own budget is 55 s).

## 7. Concerns found (LOCAL HARNESS reproduction)
1. **FIXED (R76d, this branch): idle pump wrote the lease every hour once any job record existed.** Steady idle opted-in pump: 2 writes (entity `ftlock:scan`, 139 B) per pump from step A (`pumpMaintenance.ts` `A.reconcileDrafts`: acquires and releases the lease whenever the job family is non-empty). `24_idle_pump_budget` pins 0 idle writes but does not mock `@forge/kvs` for the lease, so the budget does not count them. Cost is negligible in bytes (0.2 MB/month) but it is 1,440 write operations and a hot key per month per install, and the documented idle budget is wrong for installs that have any job record. Fixed: step A now lists and reads the job page first and takes the lease only when a record is not a readable COMMITTED job (test `35_idle_pump_no_lease`, counted on the harness `@forge/kvs` entity `ftlock`; steady pump is now 26 reads, 0 writes; the tables in section 2 and 5 were regenerated with the fix; the pre-fix numbers were 28 reads, 2 writes). Pre-fix reproduce: `32_operating_cost_pump`, `pumpIdleSteady.kvsWrites = 2`.
2. **FIXED (R76d): E refused above 20,000 findings per observation, permanently.** Now a documented degraded mode (section 11 of SCALABILITY_CONCERNS_R76.md). Before: (`MAX_OBSERVED_FINDINGS`): 20,001 findings give `LEDGER_INVALID:TOO_MANY_FINDINGS` every hour, no partial ledger, 25 reads and 5 writes each pump. Fail-closed by design, but there is no degraded mode or administrator-visible reason beyond the step failure. Reachable: 6,667 exposed projects.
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
6. Questions to settle from the data: are entity-store operations billed as KVS; is the lease write billed; reads by returned bytes (1 KB empty minimum); allowance pooled per app or per developer space; log volume per pump.
Stop rule: if any 24 h window exceeds 10 percent of a monthly allowance, stop and report.

## 9. UNVERIFIED (see also section 12)
Everything in sections 2 to 5 and 7 is local harness; hosted duration, memory, billing metering (including write bytes), log volume, install mix, cadence mix and real finding volumes are UNKNOWN. Harness latency constants (20 ms-class per KVS operation) drive the virtual ms and are not hosted measurements. Forge price changes are announced at least 3 months ahead (r72).

## 10. Corrected economics against current official docs (fetched read-only 2026-12-08)
Sources: [P] https://developer.atlassian.com/platform/forge/forge-platform-pricing/ ; [M] https://developer.atlassian.com/platform/forge/monitor-usage-metrics/ ; [O] https://developer.atlassian.com/platform/forge/optimise-forge-costs/ .
- **Entity storage and write metering.** [M]: "Storage metrics are measured in GB", covering reads and writes of key-value or entity storage; custom entity store is "not listed separately" (it falls under the entity storage metrics). [P]: "Empty KVS reads count as 1KB towards your usage, whereas non-empty reads are based on actual size." Write metering basis (bytes of value, key, per operation, transaction accounting), rounding, and custom-entity index cost: **undocumented** on all three pages ([P]: "The page doesn't describe how writes are measured"; [O]: "Custom Entity Store metering, index costs, and entity costs are not specified"). This document therefore uses stored value bytes and counts entity operations as KVS; both UNVERIFIED.
- **Storage retained.** [O]: "KVS reads and writes are billed by data volume"; no stored-GB-month price appears on [P], [M] or [O]. So retained bytes drive cost only through the writes that created them and any platform storage limit (UNKNOWN), not through a GB-month charge. Retained bytes are still reported in the JSON: governance namespace after two runs 37 KB / 165 KB / 1.41 MB (small / medium / large); per scheduled run stored 11 KB / 75 KB / 698 KB (`capacity_integrated.json`). **Retention (`storageKeys.ts`):** raw evidence chunks and job entities 90 days; manifests, governance records, ledger, history pages/index, priority index 365 days. At daily collection the 90-day chunk window holds about 90 runs (large about 63 MB, small about 1 MB); weekly about 13 runs. **Index amplification:** priority index about 85 B per campaign item (83.7 KB at 990 items, R76c measurement) plus one manifest per campaign; ledger about 1.1 KB per finding (22.7 MB at 19,998; one extra full bucket set per new observation until GC, 28.5 MB after the second run); by-family index rows and history chains/continuation segments: NOT MEASURED in this branch (history page/index families exist, sizes bounded by page byte budget; measure on hosted).
- **Compute GB-seconds** are a parameter, not measured: pumps x seconds x 0.5 GB (section 5 tables at 0.5 / 2 / 10 s; JSON `monthly.*.pumpComputeGbS`). [O]: crashed or out-of-memory functions are billed "the lower of the function's configured timeout or the measured execution time"; default memory 0.5 GB is from the earlier r72 reading, not stated on these three pages.
- **Logs.** [P]: Logs writes USD 1.005/GB, 1 GB free; [O]: "Every call to console.log() contributes to billable log write volume." The pump and collection log volume is UNMEASURED (the harness does not capture it). Bound: 720 pumps x (log bytes per pump, UNKNOWN); at 1 KB per pump that is 0.72 MB per month per install (below the 1 GB pooled allowance by about 1,400 installs); at 10 KB per pump about 140 installs. Must be measured on hosted.
- **Retries (queue/consumer).** [O]/[P] do not address retry billing ("Retry billing is not mentioned"). Each consumer retry is a function invocation billed as compute (GB-s) by plain reading; harness retries are counted in `capacity_integrated.json` (queuePushes, duplicate delivery adds 0 jobs and 0 Jira calls) but retry compute is UNMEASURED.
- **Scheduled invocations.** 24 per day = 720 per month per installation (not opted in or opted in); each is billed as function duration. Scheduled triggers "incur function duration charges" ([O]); there is no per-invocation flagfall on [P] or [O] for scheduled triggers.
- **Migrations.** Priority-index backfill (R76c) per campaign: 46 / 630 / 2,125 reads and 2 / 13 / 41 writes (83.7 KB written at 990 items) once per legacy campaign, bounded to 8 shard rebuilds and 80 verification reads per pump; legacy single-value snapshot purge and history anchoring (step H, 25 ledgers x 3 rounds x 23 events per pump) are one-time per ledger. They are one-off, not monthly, and not included in the monthly tables.
- **History retention.** History pages and index are 365-day families written once per event page; growth is proportional to remediation events, UNMEASURED at scale here.
- **Development and staging usage can be billable.** [P]: "Usage will be measured across all environments which include production, staging, development" (also custom development environments). Exemption: from April 4, 2026, usage on up to five sandboxes per production site is exempt. [M] says metrics apply "in any environment" and offers an environment filter, without stating billing. Consequence: the hosted measurement below and all developer tunnelling/testing consume the same per-app allowance (not shared across other apps).
- **Allowance scope.** [P]: "The free usage allowance is per app, per month"; each app has its own allowance. [P] does not say how usage is aggregated across installations; the pooled-across-installs reading is an inference.
- **Prior estimate.** The earlier USD 0.02 to 1.15 per install per month (private COMM draft) is **UNVERIFIED** until reconciled with hosted data. The section 5 figures supersede it as a LOCAL HARNESS projection only.

## 11. Bounded hosted measurement plan (documentation only; NOT executed; needs exact owner approval; no payment method added, no charge authorised)
**Step 0, read the remaining allowance first.** Developer console, your Forge app, "Usage and costs" in the left menu, choose a resource (Compute, Storage reads, Storage writes, Logs), "View Details", date range current calendar month, environment filter = all; "Site breakdown" lists sites with non-zero consumption. Data refreshes daily at 12:00 UTC, retained for 60 days ([M]). The pages do NOT describe a way to see the remaining free allowance or a CLI/API for usage: remaining allowance = (free allowance on [P]) minus (month-to-date usage shown). Record the month-to-date value for every resource and the exact SHA before anything else. If month-to-date usage already exceeds 50 percent of any allowance, do not start. Expected earlier consumption (usage API returned 0 rows in r72/preflight) is UNVERIFIED: confirm it first.
**Synthetic load profile (one staging site, synthetic data, one environment, window 24 h).** (a) Not opted in, 24 pumps. (b) Opt in, small-class site, 24 pumps, one admin collection, one briefing. (c) Medium-class site, same. (d) Optionally large-class collection once. (e) Remediation list at 20 / 300 / about 990 items, 10 views each. No ledger-scale (20k) run until real coverage descriptors exist.
**Expected consumption versus allowance (from this document, LOCAL HARNESS, pump 0.5-10 s unknown).** Per 24 h: compute about 24 x (0.5 to 10 s) x 0.5 GB = 6 to 120 GB-s per site plus collection compute (small about 2 GB-s, medium about 8 GB-s, large up to about 135 GB-s upper bound) against 200,000 GB-s (0.06 percent or less); KVS reads about 0.6 MB per site-day, writes under 0.05 MB (small) to 1.2 MB (large with one collection) against 0.1 GB each (at most 1.2 percent); logs UNKNOWN against 1 GB.
**Counters to read afterwards:** per function key invocation count, duration p50/p95/max, memory; KVS read/write GB deltas; logs GB delta; compare with the harness operation counts in the JSON.
**Automatic termination conditions (any one stops the run; stop means act, then report).** (1) Any resource month-to-date plus the day's usage exceeds 10 percent of its monthly allowance in a 24 h window. (2) Any resource is above 50 percent of its monthly allowance at any reading. (3) Any pump invocation duration above 20 s, any invocation error rate above 5 percent, or any `RATE_LIMITED`/429 storm. (4) Any unexpected paid line item appears in Usage and costs, or any billing prompt. Actions: set `scheduleEnabled` OFF through `ft_setCollectionFlags_v1` (master switch; the pump then runs essential maintenance only; per-feature switches `exceptionEvaluation`, `remediationVerification`, `briefingGeneration`, `reevaluation`, `campaignRecurrence` can be turned OFF individually), then the administrator deletion tool (`ft_deleteSnapshots_v1` PREVIEW/CONFIRM/CONTINUE) removes stored evidence, and finally uninstall the app from the staging site. A staging site contributes to the same app-level billable usage ([P]).
**Out of scope without owner approval:** adding a payment method, any charge, production deployment, any customer site.

## 12. UNVERIFIED (corrections)
Write metering basis, entity-store and index billing, retry compute, log volume, hosted pump duration, by-family index and history chain growth, whether the allowance is shared across installations, and the whole monthly table remain unverified. The machine-readable inputs for the economics model are in `docs/enterprise/operating_cost_measurements_r76.json` (derived by arithmetic from the four result artifacts; LOCAL HARNESS).

## R76F IDENT2 additions (write amplification, counted from the code paths; not measured at scale, no cost figure invented)
| Operation | Extra storage operations versus the v1 path |
|---|---|
| Campaign created with N named approvers (v2) | per approver: 1 create-only link write + 1 seal overwrite (2 writes, ACTOR_LINK family) and up to 2 secret-store creates the first time that person is attributed (salt; the root once per installation) |
| Item assigned to a named person (v2) | 1 link put + 1 seal (2 writes) + 1 secret read per verification of that slot |
| Reading an item or campaign with v2 slots | 1 link read per slot + 1 secret read per distinct person (resolved per request) |
| Erasure of one person, per transformed lineage of L records of which R change | R record overwrites + 1 head slot append + 2 certificate writes (PENDING, COMPLETE) + links of kept persons (2 writes each); bounded per invocation by the existing page budget |
| Erasure LEDGER phase | 3 additional prefix walks (escalation policy, escalation, revocation cells) |
| Per-subject binding key | 1 secret delete (salt) per erased person; the root once on erase-ALL / delete-all |
Retention: family TRANSFORM_CERT (365 days max, same class as the records it certifies; one cell per transformed lineage, hashes and codes only). Secret-storage prefix `bindsec:` is registered for delete-all (root key; salts are unlistable and useless without the root).
