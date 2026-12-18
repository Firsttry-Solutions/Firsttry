# Capacity acceptance on the integrated architecture (R67 checkpoint of R66, updated R68)

**R68 update.** `@forge/events` 3.0.11 is now a pinned dependency and the real queue is bound (`queueForge.ts`): the configuration called "production (queue not approved)" below is now the platform-fault case (every push fails), no longer the shipped state. The scheduled results with a queue are therefore the capacity of the shipped architecture in the harness; the real queue itself is HOSTED_UNVERIFIED. xl longest invocation is **16.0 s** (was 34.2 s) against the unchanged 26 s internal engineering target (the platform limit of 900 s is a different thing and is not the target): the final commit made three serial passes over every chunk; one pass was removed and the others read 8 chunks concurrently, the batch cap is 15 s and the consumer soft budget 22 s. Max invocation per class is now 2.3 / 7.7 / 12.9 / 16.0 s; the other numbers in the tables are unchanged (artifact regenerated).

Evidence class of every number below: **MEASURED_IN_HARNESS**. Virtual time; a fake Jira with the shared 65,000-points-per-hour pool; a fake KVS that enforces the documented
value (240 KiB) and transaction limits; a fake queue; platform limits from `src/domain/enterprise/platformLimits.ts` (DOC or ASSUMPTION, labelled there). Nothing here is
hosted and nothing here was measured against Atlassian. Hosted behaviour is **HOSTED_UNVERIFIED** for every row.

**Two configurations are measured and must not be confused.** (1) *With a queue*: the harness binds a fake queue as a stand-in for the `@forge/events` queue, which is **NOT
approved and NOT a dependency** (the production composition root binds `createUnboundQueuePort()`, whose every push fails loudly). Every "Scheduled job" and "continued by the pump"
number below is in this configuration: it shows what the architecture does IF the queue is approved, not what ships today. (2) *Production configuration*: the queue unbound. The
results of (2) are in the section "Production configuration (queue not approved)" and they are the binding statement for what exists now.

Reproduce: `FT_SCALE_FULL=1 npx vitest run tests/runtime/acceptance/04_capacity.test.ts` (large and xl are skipped without `FT_SCALE_FULL=1`; `FT_WRITE_CAPACITY=1` rewrites
the artifact). Results: `tests/support/scale/results/capacity_integrated.json` (committed; compared with the fresh measurement; no wall-clock value in it).

## What is measured (and what is not)

The path measured is the real one: `registerEnterpriseModules` -> central authorisation -> `ft_startCollectionJob_v1` / `ft_setCollectionFlags_v1` -> collection plane (admission,
job store on the `ftjob` entity, sharded publication: chunks, dataset manifests, run manifest, commit) -> hourly pump -> deletion planner. The collection kind is **SHALLOW**
(users, projects, permission schemes). The per-user group and per-project grants calls of the r64 model (206 / 2,835 / 31,323 / 131,403 calls) are NOT in the sharded plane; the
r64 call-count formula (target T2) therefore does not apply to these runs and the measured call counts are not compared with it.

## Measured results

| Class | Scheduled job | Wall time (virtual) | Jira calls / points | 429 | KVS writes | Largest value | Max invocation | Chunks | Stored bytes | Queue pushes |
|---|---|---|---|---|---|---|---|---|---|---|
| small | COMMITTED | 153 s | 3 / 132 | 0 | 28 | 3,179 B | 2.3 s | 2 | 11,107 | 1 |
| medium | COMMITTED | 158 s | 27 / 2,321 | 0 | 51 | 17,684 B | 7.7 s | 7 | 75,176 | 1 |
| large | COMMITTED | 26,247 s (7.3 h) | 264 / 23,204 | 0 | 334 | 17,760 B | 12.9 s | 69 | 697,835 | 34 |
| xl | COMMITTED | 130,476 s (36.2 h) | 1,220 / 111,020 | 0 | 1,471 | 32,429 B | 16.0 s | 317 | 3,028,730 | 164 |

Wall time of a scheduled job includes the hashed first-batch start jitter (0 to 900 s, `COLLECTION_POLICY`), the hop latency between invocations and the hourly quota windows
(xl used 111,020 points, so at 65,000 per hour it needs at least two windows). No KVS rejection occurred in any class (`kvsRejected` 0); the largest value is 32,429 B (13% of the
240 KiB limit). Duplicate delivery (repeated pumps and queue deliveries in the same virtual instant) added **0 jobs and 0 Jira calls** in every class. The pump of an
**unlicensed** installation made **0 Jira calls, 0 KVS writes, 0 queue pushes** in every class. The run **deleted with proof** (`DELETED_PROVEN`, 0 chunk keys left) in every class.

### Production configuration (queue not approved): scheduled collection

| Class | Result of the scheduled path with the queue unbound |
|---|---|
| small, medium, large, xl | The pump admits one job and every wake push fails loudly; **0 Jira calls, 0 chunks**, the job ends **ABANDONED / EXPIRED** after the 72 h scheduled job age (72 pump rounds). |

**BLOCKED(approval)**: scheduled collection does not collect anything in the shipped configuration; the pump only admits and wakes, the queue consumer does the work. The
"Scheduled job" table above is therefore the capacity of the architecture once `@forge/events` is approved and bound, not a current capability. Nothing was activated.

### Administrator-started job (`ft_startCollectionJob_v1`)

| Class | UI-only continuation, PRODUCTION configuration (repeated calls with the same `clientRequestId`, queue unbound) | With a queue standing in (ASSUMED approved) and the hourly pump | Max UI invocation |
|---|---|---|---|
| small | COMMITTED in 1 call, 2.2 s | COMMITTED | 2.2 s |
| medium | COMMITTED in 2 calls (the job reported a quota resume time at the next window; wall time 4,427 s includes that wait) | COMMITTED | 7.5 s |
| large | **PARTIAL** after 24 calls, 23.1 h (manual job maximum age 24 h, `manualMaxAgeMs`) | COMMITTED | 15.2 s |
| xl | **FAILED** after 24 calls, 23.1 h | COMMITTED | 7.4 s |

Finding, stated plainly: in the production configuration a large or xl collection started by an administrator does **not** finish through UI calls alone inside the 24-hour manual
job age (PARTIAL and FAILED). What would carry it, the queue continuation, is **BLOCKED(approval)** (`@forge/events` is not added). With a queue the harness commits both classes.
The maximum validated collection size in the shipped configuration is therefore **medium** (administrator-started, UI-only). Large and xl are BLOCKED(approval).

## The r64 targets T1 to T10, kept as written, with the status of each

Class budgets: the platform limits used are in `platformLimits.ts` (UI invocation 25 s, scheduled pump 55 s, queue consumer 300 s: the integrated architecture runs each class of
invocation inside its own budget; r64 T1 used one per-chunk figure). Status words: MET, NOT MET, NOT MEASURED, BLOCKED, HOSTED_UNVERIFIED.

| # | Target (r64, unchanged) | Status in the integrated harness | Evidence |
|---|---|---|---|
| T1 | Collection duration: wall p95 and longest single invocation per class (small 20 s, medium 20 s, large 23 s, xl 26 s; every invocation at most 25 s at 1x) | Longest invocation: small 2.3 s MET, medium 7.7 s MET, large 12.9 s MET, **xl 16.0 s MET against 26 s (R68; was 34.2 s)**. Wall p95 (39 s, 128 s, 14,066 s, 24,472 s): small 153 s and medium 159 s are NOT MET as scheduled jobs (they include up to 900 s of start jitter, so the comparison is not like for like; the administrator-started small job took 2.2 s MET); large 26,251 s and xl 130,494 s NOT MET and the r64 text itself says large and xl assume a Tier 2 pool and must report BLOCKED_BY_POOL otherwise: **BLOCKED_BY_POOL** (this harness is the default pool). Every UI invocation at most 25 s: MET (max 15.2 s) | `04_capacity` |
| T2 | API calls exactly the r64 formula; at most 110% with 5% 429 | **NOT MEASURED** (shallow plane only; the deep grants calls are not part of the sharded plane). Burst-429 behaviour is covered by the Lane 2 suites, not by this run (`jira429` is 0 here) | n/a |
| T3 | Storage: every value at most 200 KiB; zero value-too-large rejections; stored bytes at most 125% of the model | Largest value 32.4 KB MET; `kvsRejected` 0 MET. Stored bytes per collection are measured (11 KB, 75 KB, 698 KB, 3.03 MB) but NOT compared with the r64 deep-collection model for the reason in T2 | `04_capacity` |
| T4 | Export: no response above 4.8 MB, no invocation above 25 s, offline verifier INTEGRITY_VERIFIED on formats 2 to 5 and a sharded large pack, one changed byte fails | Offline verifier: formats 2, 3, 4 and a built format 5 verify, one changed byte fails: MET (`03_evaluation_export_verify`). **Export of a committed sharded run is BLOCKED (B2)**: no format-4 evidence document can be built from shallow sharded datasets, so a sharded large pack cannot be produced | `03`, pinned `it.fails` |
| T5 | Queue: events per collection, at most 500 per minute, payload at most 100 KB, no cyclic chain above 1,000 pushes | **BLOCKED(approval)**: the queue is not approved; in the shipped configuration no push is accepted. With a stand-in queue the pushes are 1, 1, 34 and 164 per class (within the 63 and 246 of the r64 table for large and xl); payload and chain limits are enforced by the Lane 2 policy tests | `04_capacity` artifact, Lane 2 suites |
| T6 | Failure recovery: kill at every boundary, run resumes, no duplicate snapshot | Kill at every KVS write boundary of the administrator job: no committed-but-incomplete evidence, the same `clientRequestId` completes the SAME job: MET (small tenant). The per-chunk-boundary matrix over large and xl is NOT MEASURED here | `01_collection` |
| T7 | Duplicate execution: same slot delivered 2, 5, 20 times: one snapshot, one run of calls | Same-instant repeated pumps and queue deliveries add 0 jobs and 0 calls in all four classes: MET. The 20-fold concurrent delivery is NOT MEASURED | `04_capacity`, `01_collection` |
| T8 | Licence enforcement: unlicensed 0 Jira calls, 0 KVS writes except one skipped-unlicensed record per day, paid keys LICENSE_REQUIRED, free floor works; non-administrator FORBIDDEN before licence detail | MET in all four classes (0 / 0 / 0 pushes) and for the paid keys; non-administrator before licence detail: MET (`runtimeF/authRuntime`). Licence flipping inactive mid-run: NOT MEASURED here | `04_capacity`, `01_collection`, `05_delegation` |
| T9 | Memory (peak heap at most 70% of configured memory) | **NOT MEASURED** (the harness does not model a heap) | n/a |
| T10 | Determinism: same seed, byte-identical fixtures; same fixture twice gives the same content hash | MET for the artifact: it contains no wall-clock value and equals the fresh measurement on re-run (small and medium on every run) | `04_capacity` |

### Proposed revisions (separate from the targets above; none is applied)

1. (Withdrawn in R68: the 26 s xl target is met without changing it.)
2. T1 wall time of a scheduled job: state it from the end of the start jitter, or add the jitter ceiling (900 s) to the target.
3. Add a target for the administrator-started job: "COMMITTED by UI calls plus the hourly pump" for large and xl, and "UI-only continuation is not required to commit".
Revisions require an owner decision; they are not part of the evidence above.

## Maximum validated capacity per capability (in the harness, nothing hosted)

| Capability | Validated maximum | Limit that applies |
|---|---|---|
| Scheduled shallow collection (pump) | **BLOCKED(approval)** in the shipped configuration (0 calls). With a queue standing in: xl (317 chunks, 3.0 MB, 111,020 points) COMMITTED | queue not approved; with it, wall time 36 h on the default pool (BLOCKED_BY_POOL for the r64 time target) |
| Administrator-started collection | small and medium, UI-only (shipped configuration). Large and xl: BLOCKED(approval) | manual job maximum age 24 h; queue continuation not approved |
| Storage per value | 32.4 KB at xl | 240 KiB per value; 0 rejections |
| Run deletion | xl run deleted with proof | lease fence required |
| Export of a sharded run | **not validated** (BLOCKED B2) | no evidence document can be built from sharded datasets |
| Campaigns and decisions on sharded evidence | **local proof** (`08_sharded_lifecycle`, small site): the admin FULL collection stores grants; campaigns, decisions and export read the committed sharded run. Large and xl FULL admin collection: **not validated** (15 s UI slices inside the job deadline; the scheduled collection has no per-project grants) | a hosted run on a real site |
| Role assignments | 300 ledger entries per installation (stated bound), compare-and-set on one control record | `ROLE_LEDGER_MAX_ENTRIES` |

## Not covered by this document

The approved-queue behaviour (stand-in only), hosted behaviour, hosted entity-query semantics, real Jira latency and rate limits, queue behaviour, memory, per-chunk kill matrices at large and xl, 5% 429 injection, and the
deep (grants) collection. All are HOSTED_UNVERIFIED or NOT MEASURED as marked.
