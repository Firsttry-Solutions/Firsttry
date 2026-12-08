# KVS migration of main (R72): analysis and design

Scope: replace the five runtime-contract violations recorded on main (tests/ci/runtime_contract.test.ts, KNOWN_DEFECTS before this branch) by reusing the verified enterprise migration (enterprise/integration-r67), with NO manifest scope change, NO bulk data migration, NO deletion. Tags: VERIFIED = checked in this repository or installed package today; UNVERIFIED = not provable offline (needs a hosted check or an owner decision).

## 1. What each legacy call site did

| Site | Legacy call | Actual runtime behaviour on @forge/api 7.0.0 |
|---|---|---|
| phase6/snapshot_storage.ts `import { storage, api }` | named import `api` | `api` is not an export of the installed @forge/api: undefined at runtime (VERIFIED by the contract test). Unused. |
| phase6/snapshot_storage.ts `storage.list({ prefix })` | listing by prefix | `storage.list` does not exist (VERIFIED): the call threw, a catch returned `[]`. `listRuns`, `listSnapshots`, `SnapshotLedger.getAllSnapshots`, and therefore `RetentionEnforcer`, always saw "no records". |
| `storage.set(key, value, { ttl })` in snapshot_storage (runs, snapshots), distributed_lock, ledger lock | 90-day TTL on runs and snapshots, 90 s on the snapshot lock, 330 s on the ledger lock | installed `storage.set` takes two arguments (VERIFIED): the TTL was ignored. Runs and snapshots never expired; lock records never expired. |
| backbone/ledger.ts lock | `storage.set(lockKey, ...)` and delete | never checked for an existing lock: it excluded nobody. |
| distributed_lock.ts | get, then set when absent | non-atomic, and a leftover record blocked that key for ever (no expiry). |

Two further latent defects were found while migrating and are fixed because the same code paths are touched: the run-list prefix was built with `makeStorageKey(tenant, ns, '')` (rejects the empty segment, so it could never have listed), and `SnapshotLedger.getAllSnapshots` used the prefix `snapshot:<tenant>:` which matches no key the code writes.

## 2. Do storage and kvs address the same data and keys?

- The code in the PRODUCTION 3.0.0 source (commit 4628a279, approved production deployment 2026-12-05; see PRODUCTION_300_IDENTITY.md) already writes and reads exactly these keys through `@forge/kvs` 2.1.3 with plain JSON strings and no TTL (VERIFIED by `git show 4628a279:...`). Records written by 3.0.0 are therefore kvs-native; main-with-kvs reads them through the same API, same keys, same values.
- Records written by 2.2.0-era code through legacy `storage.set` (customers still on major 2: 2 of 4 production installations, per the 2026-12-08 monitor snapshot) are read by kvs only if legacy storage and KVS address one record space. The official Forge pages fetched today (storage API reference, KVS migration link, limits) do not state this either way (UNVERIFIED in docs); the migration guide URL itself could not be retrieved (HTTP 404 on the paths tried). The enterprise lineage asserts it in a code comment, and the installed legacy client (@forge/storage 2.0.3) and kvs 2.1.3 use different transport endpoints (UNVERIFIED equivalence). Mitigations: (a) the code reads only, never rewrites or relocates data; (b) an unreadable key degrades to "no record" exactly as the broken listing did before; (c) owner-gated hosted proof is listed in section 9.
- Key rules (VERIFIED, limits page): max 500 characters, `/^(?!\s+$)[a-zA-Z0-9:._\s-#]+$/`, value 240 KiB. App keys are built by `makeStorageKey` (`[A-Za-z0-9._-]` segments, 80 characters each), so they satisfy both.
- Prefix query: legacy `startsWith` is `WhereConditions.beginsWith` in KVS (VERIFIED, storage reference page); results are lexicographic and paginated by cursor; `infra/list_by_prefix.ts` follows the cursor and throws on a runaway loop.

## 3. Legacy record compatibility

No record is migrated, rewritten, renamed or deleted. Value shapes are unchanged (JSON strings; the ledger head/meta/block shapes are untouched). `tests/phase6/kvs_migration_compat.test.ts` seeds records in the exact old shapes (no expiry, no lease fields) and asserts they are read, listed and chained from, and that the store is byte-identical afterwards with zero write calls.

## 4. Retention and TTL

- The old `{ ttl }` was ignored, so every stored run and snapshot is permanent. New writes pass NO TTL, deliberately: adding an expiry now would start deleting customer evidence the old code kept, and 3.0.0 also writes without TTL.
- A second trap: because listing never worked, `RetentionEnforcer` never deleted anything. Making listing work would silently activate age/FIFO deletion (90 days by default) over all historical snapshots. `RetentionEnforcer` therefore takes an explicit third constructor argument `deletionApproved` (default false): it computes and reports what it WOULD delete and deletes nothing. The two scheduled callers keep working unchanged (the second `nowISO` argument they never passed is now optional, removing two tsc errors). Enabling deletion, or adopting the 3.0.0 grace/reconciliation protocol (`historical_unknown`, 180-day ceiling), needs a separate owner approval. This branch deletes nothing and mutates no historical record.

## 5. Locking

Both locks are explicit leases (`src/infra/lease.ts`): the record carries `expiresAtUtc`, every reader evaluates it, and a platform TTL (2 x lease) is only clean-up. Free key: atomic `FAIL_IF_EXISTS` create. Expired lease: overwrite, then re-read to confirm our token won (a residual takeover race remains; best effort, as before). Release deletes only our own token. Existing records are read transparently: `lock:<tenant>:<ms>:<rand>` (snapshot lock; lease = ms + 90 s) and `{token, acquiredAtUtc}` (ledger lock; + 330 s). An unrecognised record is treated as HELD (fail closed, logged). The ledger lock now actually excludes concurrent appends (bounded retry of 5 attempts, then `FT_PROOF_LEDGER_LOCK_FAILED_v1`); before, it excluded no one.

## 6. Interrupted writes and recovery

No multi-step data migration exists, so there is no half-migrated state. Runtime interruptions: a crashed lock holder is recovered by lease expiry (tested with a legacy year-old orphan); an append killed between block and head write releases its lock and the retry rewrites the same block then head/meta (tested). A snapshot written but not ledgered still fails closed and a retry reports an immutability violation (unchanged behaviour).

## 7. Rollback

Redeploy the previous bundle. Data is untouched and was never converted, so older code reads it as before (new lock records are JSON strings an old reader sees as a held lock until the platform TTL clears them, at most 2 x lease).

## 8. Customer upgrade behaviour

No manifest, scope, egress or runtime change is made here. Per Forge versioning, a manifest without permission changes is applied as a minor upgrade within the installed major (UNVERIFIED for this app's exact diff; the production 3.0.0 line is major 3). Whether this lineage can ever be released is an owner decision: it is not the production 3.0.0 source (see PRODUCTION_300_IDENTITY.md), so nothing here is deployed or proposed for deployment.

## 9. Dependency and open items

`@forge/kvs` 2.1.3 (the version verified in the enterprise lineage) is added; `@forge/events` is not. It depends on `@forge/api ^8.5.1`, while main stays on 7.0.0 (storage present; 8.5.1 has no runtime `storage`): an `overrides` entry pins the nested copy to 8.5.1 (npm would otherwise resolve 8.6.0), so two @forge/api copies are installed. `npm audit`: 0 vulnerabilities; audit policy gate PASS. UNVERIFIED: bundling and runtime behaviour of the nested @forge/api on the hosted platform. Owner-gated hosted proofs still open: (1) a legacy-written record readable via kvs on a staging site; (2) bundle/deploy of the nested copy; (3) any retention deletion policy.
