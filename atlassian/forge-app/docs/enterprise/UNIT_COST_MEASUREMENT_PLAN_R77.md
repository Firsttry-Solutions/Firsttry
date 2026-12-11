# Unit-cost measurement plan (R77, internal engineering)

Audience: engineering and the owner. Internal. This page prepares the measurement of what one installation costs the operator to run on Forge. It states no price, no margin and no customer-facing figure, and it contains no hosted measurement: every number the repository can produce today is LOCAL_SIMULATED. Hosted unit cost per install (gap G9 of `PAID_LICENSING_READINESS_R77.md`) stays NOT_DONE until the owner-run procedure in section 5 is executed.

## 1. Evidence classes

| Class | Meaning | Where it comes from |
|---|---|---|
| LOCAL_SIMULATED | Counters of the simulated platform (FakeKvs, FakeJira, virtual time, harness latency constants) around the real handlers. Reproducible, deterministic. | `tests/licensing/unitCostCountersR77.test.ts`, the R76d measurements (`OPERATING_COST_MEASUREMENTS_R76.md`) |
| DOCUMENTED_PLATFORM | A rate or limit that Atlassian publishes. Never copied into this repository as a number without a fetch date and URL. | Owner or engineer fetch, recorded with date |
| HOSTED_MEASURED | Read from a deployed Forge environment (invocation metrics, logs, KVS usage). | Section 5, BLOCKED_ON_OWNER |
| CUSTOMER_OBSERVED | Anything a customer reported. | None exists |

A LOCAL_SIMULATED count is a count of operations and bytes. It is not a duration, not a memory figure and not a bill: the simulation has no GB-seconds, and the platform's billing units for storage are not known to the harness.

## 2. Forge cost drivers and how each is observed

| Driver | What it is | LOCAL_SIMULATED observable | Needs HOSTED_MEASURED |
|---|---|---|---|
| Function compute (GB-seconds) | Invocation duration times the memory allocated to the function, summed over invocations. Memory is set in the manifest; duration is what the app controls. | Invocation count per operation; virtual milliseconds (harness latency constants, NOT real duration) in the R76d artifacts | Yes: per-invocation duration and the configured memory, from the Forge developer console metrics for the environment |
| KVS reads | Read operations (get, query, entity get) | `kvsReads` per operation, and `opsByKind` | Yes: the platform's billed read units may differ from operation counts (a query returning many rows) |
| KVS writes | Write operations (set, delete, transaction, entity set) | `kvsWrites`, `bytesWritten` | Yes: billed write units |
| KVS stored bytes | Data at rest, grows with retention (default 90 days, increases need an entitlement) | `bytesWritten` per collection; stored footprint of a world (R76d: governance namespace) | Yes: storage usage per installation |
| Logs | Log lines per invocation. The app logs bounded audit markers (`[FT_ENTERPRISE_AUDIT]`) and error codes, no Jira content. | Not counted by the harness (a gap: see section 4) | Yes: log volume per day per installation |
| Queue and events | Async consumer pushes for collection continuation | `queuePushes` | Yes: if the platform meters it |
| Jira API calls | Not an operator cost; a rate-limit budget shared with the customer's site (points per hour) | `jiraCalls`, `jiraPoints` | The platform's rate limit applies on the customer site |
| Egress | None: the manifest has no `permissions.external`, so no outbound fetch cost exists in the FREE build | Not applicable | Not applicable |

The cost model in `FINANCIAL_OPTIMISATION_R77.md` is about a customer's seats, not the operator's cost, and is unrelated.

## 3. The local counter harness

`tests/licensing/unitCostCountersR77.test.ts` reuses the existing scale-harness meter (`tests/support/scale/meter.mts`) and the existing delta probe (`tests/support/scale/costMeter.mts`). It adds no new engine and no new counter. It wraps three customer operations on the shipped resolvers and records, per operation, KVS reads and writes, bytes read and written, Jira calls and points, queue pushes and the operation kinds:

| Operation | How it is driven | Expected shape (asserted) |
|---|---|---|
| COLLECT | `ft_startCollectionJob_v1` FULL, repeated with virtual time advancing until the job is COMMITTED | reads, writes and Jira calls all greater than zero; the number of invocations is recorded |
| EXPORT | the gadget's own `runExport` (verifiable evidence pack, format 5) | reads greater than zero; Jira calls exactly 0 (an export reads stored evidence); no evidence written (at most the audit record) |
| VERIFY (offline) | `tools/verify_evidence_pack.mjs` over the exported bytes | exactly 0 reads, 0 writes, 0 Jira calls: a standalone file check |
| READ | `ft_getCollectionPreflight_v1` | 0 Jira calls; no write except the mandatory audit record |

The result is committed as `docs/enterprise/unit_cost_local_counters_r77.json`, labelled `LOCAL_SIMULATED`, and the test compares a fresh run with it, so a change in storage behaviour per operation appears in review. Wall time is not recorded.

Run: `npx vitest run tests/licensing/unitCostCountersR77.test.ts --maxWorkers=1`. Rewrite the artifact after an intended change: `FT_WRITE_UNIT_COST=1 npx vitest run tests/licensing/unitCostCountersR77.test.ts`.

The existing larger measurements (pump distribution, dashboard, remediation list, ledger at 1,000 and 20,000 findings, small, medium and large classes) are in `OPERATING_COST_MEASUREMENTS_R76.md` and `tests/support/scale/results/`. They are reused as they are and are not repeated.

## 4. Known limits of the local numbers

- No duration, no memory, no GB-seconds: only the owner-run hosted procedure can supply them.
- Log volume is not metered by the harness. A hosted run must count log lines and bytes per operation.
- KVS billing units are the platform's, not the harness's operation counts; the mapping is HOSTED_UNVERIFIED.
- One synthetic tenant size (small) is in the committed artifact. Medium and large classes are in the R76d artifacts.
- The numbers say nothing about price, margin or a break-even customer count. No such figure is derived or stated here.

## 5. Hosted measurement procedure (BLOCKED_ON_OWNER, nothing here has been run)

Staging or development environment only, a synthetic site, never production, no billing change. Needs the owner's Forge login and an approval naming the environment and the exact commit (see `PAID_LICENSING_READINESS_R77.md`, steps H0 to H2).

1. Deploy the approved commit to the named non-production environment and install on a synthetic site of a known size class.
2. Run each operation of section 3 once on an idle site (collect to COMMITTED, export, preflight read), and the scheduled pump for a fixed number of hours with scheduled collection enabled and disabled.
3. Per operation and per hour, record from the developer console and the logs: invocation count, duration (p50 and maximum), configured memory, KVS read and write units, stored bytes, log lines and log bytes. Keep the raw console exports and the commands used.
4. Compute GB-seconds as duration times memory per invocation from the recorded values, never from the harness virtual time.
5. Compare each hosted operation count with the LOCAL_SIMULATED counters of the artifact and record every difference as a finding. A difference is a result, not a failure.
6. Only then state a per-install cost, with its evidence class, size class, date and commit. Pricing is a separate owner decision and is not part of this document.

## 6. Status

| Item | State |
|---|---|
| Cost drivers listed | Done (section 2) |
| Local counter harness and artifact | Done, LOCAL_SIMULATED |
| Log volume counter in the harness | NOT_DONE (hosted measurement needed) |
| Hosted measurement | BLOCKED_ON_OWNER |
| Per-install unit cost | NOT_DONE |
