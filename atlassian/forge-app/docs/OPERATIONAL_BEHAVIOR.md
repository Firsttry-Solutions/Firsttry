# Operational Behavior

**Verified against the code**: 2026-11-29. Earlier versions described a `fiveMinute` scheduler, scheduled evidence collection and a "12 hours" token-refresh trigger. `manifest.yml` declares none of these.

## Scheduled triggers declared in `manifest.yml`

| Trigger | Interval | What it does today |
|---------|----------|--------------------|
| `drift-monitor-daily` | daily | Runs `continuous-drift/scheduled.run`. Drift collection is not implemented: each run records a failed health state with the code `FT_DRIFT_COLLECTION_NOT_IMPLEMENTED` and reads no Jira data. |
| `ft-v565-weekly-snapshot` | weekly | Disabled unless an administrator enables it through a resolver call (the gadget has no control for it). When enabled, it reads project and field metadata with the app's identity and stores the result in the app's Forge storage. Nothing in the gadget or the export reads that stored result. |

There is no 5-minute trigger, no cadence gate that customers can observe, and no scheduled clean-up.

## Manual actions

- **Run Access Review** (Jira administrators): reads users, `jira-administrators` membership and projects, then stores the result.
- **Export** (Jira administrators): downloads the stored record as a ZIP of report files.

## Failure behaviour

- If the administrator-permission check cannot confirm administrator permission, the request is denied.
- If a Jira request in the scan fails, the scan reports the failure instead of a result.
- Failure handling of Forge platform limits (timeouts, rate limits, storage quotas) has not been verified against a live site.
