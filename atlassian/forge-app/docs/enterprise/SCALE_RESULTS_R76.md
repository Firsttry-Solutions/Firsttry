# R76 scale-gated test results (QA3, 2026-12-08)

Evidence class: **LOCAL_HARNESS** (FakeKvs, virtual clock, injected evidence descriptor, synthetic Jira). Not hosted, not production, not customer. Wall time below is the machine running vitest, not Forge runtime time; "virtual" figures are the harness clock.

## Conditions
Baseline `integration/r76g` fccd03c7 plus QA3 commits; Node v22.23.5; 4 vCPU Intel Xeon 2.30 GHz; one test at a time (no parallel vitest), `FT_SCALE_FULL=1`, selected by `-t`. The host was shared with other agents: load average (1/5/15 min) was 1.45/3.11/4.26 before the first run and 3.17/3.29/4.25 after it (the runs themselves raise the 1-minute figure by about one core). CPU is bash `time` of the whole `npx vitest run` process tree.

| Test (file) | Result | Wall (s) | CPU user / sys (s) | Load before -> after |
|---|---|---|---|---|
| `19_full_admin_scale` xl | 1 passed (3 skipped by filter) | 56.8 | 55.4 / 2.7 | 1.45 -> 3.17 |
| `33_operating_cost_ledger` findings19998 | 1 passed | 12.2 | 12.2 / 0.9 | 3.17 -> 3.14 |
| `33_operating_cost_ledger` findings20001Degraded | 1 passed | 12.1 | 11.9 / 1.0 | 3.14 -> 3.25 |

Vitest-reported test time: 54.1 s, 9.6 s, 9.1 s. Logs: scratch `/tmp/qa3/*.log`.

## What each run proves (the committed artifacts equal these measurements for the asserted fields)
**xl administrator FULL collection** (`full_admin_capacity.json`, `MEASURED_IN_HARNESS`, hourly point cap 3,000 is an ASSUMPTION in `policy.ts`): 1,080 resolver calls, 165 virtual hours, 62,046 Jira calls / 497,251 points, 399 project/search calls, max UI invocation 16,384 ms (asserted < 26 s), 1,228 chunk keys. Terminal state `COMMITTED / PARTIAL_COMMITTED`: datasets `accounts`, `permissionSchemes`, `projectSchemeMapping`, `projects` sealed, **`projectRoles` FAILED `DEADLINE_RESERVE`**. So xl does NOT complete a full collection within the modelled window; it ends PARTIAL honestly. Medium and large (also in the artifact) seal all five datasets.

**findings19998 / findings20001Degraded** (`operating_cost_ledger.json`): the exception ledger converges in 5 pumps; each pump's virtual invocation <= 55 s (observed max 3,840 ms), steady state 0 writes. 19,998 findings -> ledger `COMPLETE`, 19,998 entries; 20,001 -> `PARTIAL` with `FINDINGS_TRUNCATED:1`, 20,000 entries kept (degraded mode, as asserted). Bytes written per converge pump about 5.6-6.1 MB.

## Limits of the claims
* **(Superseded by R76h, see `SCALE_RESULTS_R76H.md`: the shipped view is now bounded and paged; the rows measured here are the pre-fix library reader.) The administrator view read of the ledger at both sizes returns `RESPONSE_TOO_LARGE`** (259 reads, 11.8 MB read, no rows). The tests assert pump convergence only; they do NOT prove that an administrator can view a 20,000-entry ledger. This is a real gap, not a pass.
* Harness only: no hosted latency, Forge memory, KVS throttling, eventual consistency, or Jira rate-limit behaviour is measured. Virtual invocation time is a model, not wall time on Forge.
* Wall time and CPU are local-machine, shared-host figures and vary with load; they are not a performance guarantee.
* Synthetic data shapes (project counts 6,666/6,667, size class xl) are assumptions, not customer data.
* No scalability claim beyond: these three cases pass their assertions and reproduce the committed artifacts. No claim of 20,000-finding support to customers.
