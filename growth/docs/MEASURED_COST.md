# Measured cost status (2026-12-03)

**Nothing can be honestly replaced with measurements yet.** The latest build has not been run by an administrator in Forge (the owner click-through is pending), and the Forge CLI exposes logs but no consumption or billing view; consumption is in the developer console (Usage) which has no API reachable from this environment.

Measured so far
- Earlier build (6.4.0) in Forge: one collection (215 accounts, 25 projects, about 220 Jira calls) 19:22:47.758 to 19:22:53.555 = 5.8 s.
- Current build: 145 additional Jira calls for permission analysis; a serial gateway run took 27 s (not a Forge measurement). Time budget guard added (18 s) so a slow site returns PARTIAL instead of timing out.
- Forge logs for the development environment show no invocation of the current build yet.

To measure after the owner click-through (read-only): collection `durationMs` and `jiraCalls` in the stored snapshot and the `[FT_ACCESS_GRANTS]` log marker; developer console Usage for functions (GB-seconds), storage and logs per environment; the daily drift trigger separately by filtering logs for `FT_DRIFT_SCHEDULED_ELAPSED`.

Scheduled-trigger cost: the daily drift monitor runs on **every installation** and currently does no useful work (its snapshot generator is a mock), so it is pure cost and a candidate for removal; removal is a manifest change (owner decision). Its per-run duration is not measured.

Conservative validation cohort (zero additional expenditure): the free allowance is per app (200,000 GB-s, 0.1 GB KVS reads and writes, 1 GB logs per month). Until measured, plan for **at most 10 pilot installations** and read usage after the first week; the model (COST_MODEL.md) is an assumption set, not a ceiling. Payment settings: the Forge billing/payment page is in the developer console and cannot be read read-only from here; owner to confirm no payment method or alert thresholds are required before the cohort.
