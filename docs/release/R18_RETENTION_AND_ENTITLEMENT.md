# Retention execution and entitlement: what is true at this commit

Pinned by `tests/ci/retention_execution_contract.test.ts`. Nothing here is production-verified.

## Entitlement source
- No authoritative source exists. The manifest declares no licensing, so Forge supplies no `context.license`; no code writes a plan record to storage; no Marketplace licensing call exists. `getTenantPlan` therefore returns `baseline` for every runtime tenant (`ENTITLEMENT_SOURCE = 'none'`). Inventing a plan from storage that nothing populates would be a made-up entitlement, so none is invented.
- `setTenantPlan` throws outside a test runtime.
- Maxima: baseline 90, Pro 180 (provisional), Enterprise 365. The default stays 90.
- To make an upgrade real, an owner decision is needed first: enable Forge licensing (a manifest change that alters the install) or define another authoritative signal. Until then Pro/Enterprise limits are unreachable in production.

## Retention execution
- The manifest schedules only the daily drift monitor and the opt-in weekly snapshot kickoff. Neither imports retention code. The only callers of `enforceRetention` are `scheduled/snapshot_daily.ts` and `snapshot_weekly.ts`, which no manifest function imports. No resolver or UI module sets a retention policy. So the app's own code runs no retention deletion. CAVEAT (found by the final audit): `SnapshotStorage.createSnapshot` and `SnapshotRunStorage.createRun` write records with a requested 90-day `ttl` (`snapshot_storage.ts`, pinned by the contract test). If the Forge platform honours it, evidence expires at 90 days regardless of any policy or plan maximum, and the 180/365-day maxima could not be honoured. Whether Forge enforces it was NOT verified (no Forge access); until verified, treat the 90-day TTL as possible automatic expiry and make no longer-retention promise.
- Automatic deletion is deliberately NOT enabled to satisfy a gate. Wiring it requires an explicit decision, a schedule entry, a policy-setting surface with server-side authorisation, and an update to the contract test.
- Clock: `RetentionEnforcer` takes an injected clock in its constructor (dependency injection for deterministic tests). `enforceRetention` accepts no time argument, no resolver can supply a clock, and the scheduled callers use the real clock.

## Historical-data protection (applies when enforcement is ever enabled)
Classification reads all of a tenant's snapshots (all pages, all types); a tenant with evidence older than the default and no stored policy becomes `historical_unknown` with a 30-day grace (nothing deleted), then a 180-day ceiling; a legacy or corrupt `review_by` is repaired, not treated as expired; an unparseable marker or unknown state aborts the run; a historical tenant may store a policy up to the ceiling; the clock is strictly validated; a stored policy above the plan maximum is kept and flagged, never purged.

Failure handling: retention decisions read all snapshots with a strict listing; any listing, read, parse or timestamp error (including an unparseable `captured_at`, which the lenient parser would read as 1970) aborts the run (nothing deleted, no marker written).

Known platform doubt: retention enumeration uses `storage.list({ prefix })`, which the installed `@forge/api` does not export at runtime (the legacy storage API exposes `query()`); only test mocks provide it. In a real Forge runtime the strict listing would throw `RETENTION_LIST_FAILED` (fail closed), so retention could not run even if it were scheduled. Fixing that is part of the decision to enable retention, not done here.

Historical production policy (whether schema 2.0 or 180-day retention was ever deployed): UNKNOWN.
