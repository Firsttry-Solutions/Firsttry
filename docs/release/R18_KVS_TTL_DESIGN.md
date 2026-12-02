# Native Forge expiry via @forge/kvs (UNPUBLISHED development branch `dev/kvs-storage-ttl`)

Not merged, not wired into the app, not verified on Forge (no Forge access). `src/infra/kvs_store.ts` + 7 simulated tests implement the documented API only. Retention enforcement must NOT be advertised until the checklist at the end is proven on a real non-production install.

## Facts (official docs read 2026-12-02: developer.atlassian.com/platform/forge/storage-reference/kvs-api/)
- `kvs.set(key, value, { ttl: { unit: 'SECONDS'|'MINUTES'|'HOURS'|'DAYS', value } })`; maximum TTL one year from the write; relative to write time.
- Deletion is asynchronous, "may take up to 48 hours"; reads may still return expired data; request `EXPIRE_TIME` and ignore values whose `expireTime` is past.
- `kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit().cursor().getMany()`; needs `storage:app`.
- The legacy `@forge/api` `storage.set(key, value)` takes no options (verified in the installed types), so every `{ ttl }` the app passes today is IGNORED: records do not expire at all.

## What the current code does vs the supported API
Writers pass `{ ttl: <seconds> }` (about ten sites: snapshots, runs, audit events, metrics, scheduler state, tokens, admin reports) to the legacy API: ignored. Enumeration used `storage.list` (does not exist) and `storage.query({prefix})` (wrong shape); reachable code now lists through `infra/list_by_prefix` (legacy query builder with `startsWith`/STARTS_WITH; the kvs clause `beginsWith` is only valid for `@forge/kvs`). The adapter here is the proposed replacement for both TTL and listing.

## Interactions analysed (what must hold before enabling)
| Topic | Consequence / rule |
|---|---|
| Original capture time vs write time | TTL starts at WRITE. Records written at capture time are equivalent; any backfill/import must compute `remaining = retention - age` (min 1 day) or the record outlives its policy. |
| Native expiry vs tenant-configured retention | TTL is fixed at write and cannot follow a later policy change without rewriting the record (a rewrite RESETS age: forbidden for existing evidence). So physical TTL should be the PLAN MAXIMUM (<= 365 days) as a backstop, and the tenant's shorter policy enforced LOGICALLY on read/export (hide, not delete). |
| Plan maximums | 90 / 180 / 365 days are all within the one-year platform maximum. A longer plan could not be honoured natively. |
| Downgrade | Existing records keep their longer physical TTL; the lower maximum applies to new writes and to visibility. No purge. |
| Historical reconciliation | Native TTL exists only on records written through kvs after migration; historical records have none and never expire, so it cannot bypass the 30-day grace/180-day ceiling mechanism. Do NOT rewrite historical records to add a TTL: that would start an unreviewed countdown. Whether keys written by the legacy API are visible to `@forge/kvs` is NOT documented on the page read: must be verified before any migration. |
| Read visibility after expiry | Up to 48 h of stale reads: always read with `EXPIRE_TIME` and filter (`getUnexpired`, `listUnexpiredByPrefix`). Unparseable expiry is treated as expired. |
| Pagination | Cursor-based; default/maximum `limit` not stated on the page; the adapter uses 100 and follows cursors; errors propagate. |
| Concurrent operations | `keyPolicy: 'FAIL_IF_EXISTS'` behaviour for an expired-but-unswept key is undocumented (an open community question): do not rely on it for the snapshot immutability check until verified. |
| Custom retention scheduling | Native TTL can replace custom age-based deletion for NEW records as a backstop; reconciliation for unknown historical policy stays custom, non-destructive and audited. |

Format assumption (unverified): `expireTime` is an ISO-8601 UTC string ending in `Z` (documented example `2026-01-15T16:12:19.000Z`); `isExpired` treats any other format as EXPIRED (fail closed).

## Verification checklist on a real non-production install (not done)
1. Write with `ttl: {unit:'SECONDS', value: 60}`; confirm `expireTime`, the stale-read window, and eventual deletion.
2. Confirm legacy-written keys are readable/listable through `@forge/kvs` and the reverse.
3. Confirm `get` with `metadataFields` response shape (the adapter accepts both the wrapped and the bare value).
4. Confirm query `limit` maximum and cursor behaviour; `FAIL_IF_EXISTS` with expired keys.
5. Only then decide whether to wire it; keep retention unadvertised until proven.
