# Forge cost model and guardrails

**Status: MODEL with stated assumptions. Only two inputs are measured; everything else is an assumption to be replaced by Forge usage data.**

Measured: a collection on the development installation (215 accounts, 25 projects, earlier build) completed in about 5.8 s in Forge. The current collector adds 145 Jira calls for the permission analysis; its Forge duration is **not yet measured** (a local run through the gateway took 27 s because calls were serial with network overhead; Forge runs them in batches of 10).

Platform rates (official Forge pricing page, read 2026-12-02): functions 200,000 GB-s free per app per month then $0.000025 per GB-s; key-value storage reads 0.1 GB free then $0.055/GB, writes 0.1 GB free then $1.09/GB; logs 1 GB free then $1.005/GB. The Forge developer pays; customers pay only Marketplace licensing. Allowances are per app, not per installation. Scheduled triggers and some storage types are not listed on the pricing table.

Assumptions (per installation per month): 4 assessments of 15 s, 30 dashboard/admin-page views of 0.5 s, 30 daily drift runs of 2 s, 0.5 GB function memory, 100 KB written per assessment, 150 KB read per view, about 40 KB of logs per assessment.

| Installs | Scenario | GB-s | KVS write GB | KVS read GB | Logs GB | Monthly cost |
|---|---|---|---|---|---|---|
| 10 | base | 675 | 0.004 | 0.049 | 0.002 | $0.00 |
| 10 | assessment 3x slower (45 s) | 1275 | 0.004 | 0.049 | 0.002 | $0.00 |
| 10 | daily trigger 10x heavier (20 s) | 3375 | 0.004 | 0.049 | 0.002 | $0.00 |
| 100 | base | 6750 | 0.040 | 0.490 | 0.022 | $0.02 |
| 100 | assessment 3x slower (45 s) | 12750 | 0.040 | 0.490 | 0.022 | $0.02 |
| 100 | daily trigger 10x heavier (20 s) | 33750 | 0.040 | 0.490 | 0.022 | $0.02 |
| 1000 | base | 67500 | 0.400 | 4.900 | 0.220 | $0.59 |
| 1000 | assessment 3x slower (45 s) | 127500 | 0.400 | 4.900 | 0.220 | $0.59 |
| 1000 | daily trigger 10x heavier (20 s) | 337500 | 0.400 | 4.900 | 0.220 | $4.03 |

**Reading:** under these assumptions, 1,000 free installations stay inside or near the free allowance (about $0.59 per month; $4 if the daily trigger were ten times heavier). The model is most sensitive to the daily scheduled drift trigger, which runs on every installation whether or not the customer uses the app. **Measure it before wide distribution.**

## Guardrails implemented
- Duplicate/concurrent collections are refused for 90 s (best-effort lock; KVS has no atomic compare-and-set).
- Bounded pagination (400 pages) and project limit (500) fail closed instead of looping.
- Collection runs only on an administrator's explicit action; no new scheduled scan was added. (The existing daily and weekly triggers are unchanged; the weekly one is opt-in.)
- Pack generation is on demand, not stored.

## Not implemented / open
- Result caching: a recent snapshot is not reused (a new collection always re-reads Jira); a minimum interval could be added if usage data shows repeated runs.
- Safe free-usage envelope and supported size limits (accounts, projects): **not measured**. The UI function limit is 25 s: sites with many thousands of accounts or hundreds of projects may time out and must be tested before claims are made. No scan duration is advertised.
- Actual consumption: not measured. Read Forge usage in the developer console after the owner acceptance run and replace the assumptions.
