# Storage writer inventory (hotfix r77, storage keys)

Base commit `9c9a196b1ba3f104f8e6ec87de0b5a030268acd7` (Hotfix4). Machine-checked: `docs/hotfix/storage_writer_inventory_r77.json` is the source of this table and is verified by `tests/hotfix_r77/storage_writer_inventory_r77.test.ts`; the test fails when a storage call site appears that is not listed here.

## 1. The documented key contract (official page, fetched 2026-12-11)

Source: <https://developer.atlassian.com/platform/forge/limits-kvs-ce/> (section "Key and object size limits", and the Custom Entity Store "Keys" rule). Saved copy of the page: sha256 `1e4040eb9180c660d4eca9f449c500dec581896ec87035db54a3027d9ca45627`. Exact lines of the page:

```
Key length | 500 | Maximum length of a key
Key format | /^(?!\s+$)[a-zA-Z0-9:._\s-#]+$/ | Keys must match the regex
Value size | 240 KiB | Maximum size of a single persisted value (in RAW)
Object depth | 31 | Maximum object depth permitted
Custom Entity Store, Keys: "Follow the regex pattern /^(?!\s+$)[a-zA-Z0-9:._\s-#]+$/", "Contain at least 1 character", "Not be empty", "Not contain only blank space(s)", "A key can contain a maximum of 500 characters."
```

Consequences used below: a key must match the regular expression, be 1 to 500 characters, and not consist only of whitespace. The character class has no forward slash (`/`), at-sign, vertical bar or bracket. The page documents no behaviour for a key outside the class. Whether the hosted platform refuses such a key on write, read, delete or query is **not observed** (hosted evidence: none); the owner decision is to correct now and not to rely on a platform refusal.

## 2. Method (one pass, all writers)

1. Entry: `manifest.yml` declares exactly one runtime handler, `gadget-resolver.handler` (`src/gadget-resolver.ts`). Registered resolvers (25): `debugSnapshotState`, `ensureFirstSnapshot`, `exportTrustSnapshot`, `ft_contractProof_dashEnvelope_v1`, `ft_deleteSnapshots_v1`, `ft_getDashboardState_v1`, `ft_getEnterpriseGovernanceState_v1`, `ft_getEnterpriseSellabilityPanels_v1`, `ft_getInstallMarker_v1`, `ft_getRuntimeProof_v1`, `ft_getSnapshotAnchor_v1`, `ft_getTrustPanelProof_v1`, `ft_setUiBuildSha_v1`, `ft_smokeIdentity_v1`, `ft_uiLogRelay_v1`, `getBackendBuildIdentity`, `getBuildInfo`, `getDashboardSnapshotV1`, `getSnapshotDebug`, `getSnapshotVariant`, `getStatusSnapshot`, `key`, `ping`, `probe`, `refreshNow`.
2. Import closure from that entry (static imports, re-exports, literal dynamic imports and literal `require`; the same engine `tests/support/shippedGraph.mts` as `tests/migration/no_legacy_storage_in_shipped_graph.test.ts`).
3. Every call that writes or deletes in Forge storage inside the closure (TypeScript type checker, not name matching): `set`, `setSecret`, `batchSet`, `delete`, `deleteSecret`, `batchDelete` on the key-value store, a custom entity or a transaction builder, plus calls of the app wrappers whose key comes from the caller (`storageSetJson`, `setWithRetention`, `commitWithRetention`). Any use of the imported `kvs` binding other than `kvs.<member>` (alias, argument, destructuring) is reported as an escape; there are none. No `setSecret`/`deleteSecret`/`batchSet` call and no legacy `@forge/api` `storage` call exists in the shipped closure.
4. Result: 77 call sites in 29 writers, in 34 files that import the key-value store. Custom entities: one (`ftlock`, a lease record). Queues, SQL and object store: none.
5. A grep over all of `src` (excluding the UI sources and tests) finds 32 further files with storage calls that are NOT in the closure (section 5); they are recorded so that a file becoming reachable is noticed.

## 3. Writers

Legend. Compliance: COMPLIANT = every character of every key is provably inside the documented class (constants, `sanitizeKey` output, hex digests, digits, ISO-8601 timestamps, `makeStorageKey` segments); CONDITIONAL = a caller- or platform-supplied identifier is interpolated without a charset check (condition stated). Coverage: LEGACY_FAMILY = listed by a delete-all family in `src/infra/legacyStorageFamilies.ts`; GOVERNED_PREFIX / POINTER = the governed snapshot, chain and pointer keys of `ft_deleteSnapshots_v1`; OPERATIONAL = the deletion's own records; EXCLUDED_BY_DESIGN = stated reason. Live = a registered resolver reaches the writer.

| Id | Files (call sites) | Key pattern | Compliance | Delete-all coverage | Live | Readers | Indexes | Migrations | Export consumers |
|---|---|---|---|---|---|---|---|---|---|
| W01_STATUS_LEDGER | backbone/ledger.ts, backbone/storage.ts (4) | `ft:ledger:v1` | COMPLIANT | LEGACY_FAMILY / STATUS_LEDGER | YES: getDashboardState/ft_setUiBuildSha via updateLedger (gadget-resolver.ts) | backbone/ledger.ts getLedger/loadOrInitLedger (kvs.get through storageGetJson) | none | none | none |
| W02_BLOCK_LEDGER_LOCK | backbone/ledger.ts (2) | `ft:lock:ledger:v1:<sanitizeKey(tenant)> (TTL lock, deleted in finally)` | COMPLIANT | LEGACY_FAMILY / BLOCK_LEDGER | no: appendLedgerBlock_v1 has no shipped caller outside phase6 snapshot storage (itself not called by a registered resolver) | backbone/ledger.ts (set with NX-style check) | none | none | none |
| W03_BLOCK_LEDGER | backbone/ledger.ts (3) | `ft:ledger:v1:<sanitizeKey(tenant)>:{s:<segment>:b:<seq>\|head\|meta}` | COMPLIANT | LEGACY_FAMILY / BLOCK_LEDGER | no: no registered resolver reaches appendLedgerBlock_v1 | backbone/ledger.ts verifyLedgerWindow_v1/verifyLedgerFull_v1 | head and meta records | none | none |
| W04_AUDIT_SNAPSHOT | core/audit_snapshot/storage.ts (2) | `audit_snapshot:record:<cloudId>:<snapshotId>, audit_snapshot:index:<cloudId>` | CONDITIONAL: cloudId is the Forge-supplied site UUID (letters, digits, hyphen); snapshotId is 16 hex. Not sanitised in code | LEGACY_FAMILY / AUDIT_SNAPSHOT | YES: exportTrustSnapshot (administrator) | core/audit_snapshot/storage.ts getSnapshotRecord/getIndex | index record audit_snapshot:index:<cloudId> | none | exportTrustSnapshot returns the record to the administrator |
| W05_INSTALLATION_ID | enterprise/installation.ts (1) | `ft:lifecycle:v1:<sanitizeKey(tenant)>:installationId` | COMPLIANT | LEGACY_FAMILY / INSTALLATION_ID | YES: ft_getEnterpriseSellabilityPanels_v1 (enterprise/lifecyclePanel.ts) | enterprise/installation.ts getOrCreateInstallationId | none | none | none |
| W06_VERIFY_AUDIT | enterprise/verifyAudit.ts (2) | `ft:verify:v1:<sanitizeKey(tenant)>` | COMPLIANT | LEGACY_FAMILY / VERIFY_AUDIT | no: recordWindowVerify/recordFullVerify have no shipped caller | enterprise/verifyAudit.ts readVerifyAudit | none | none | none |
| W07_FIRST_RUN_SEEN | gadget-resolver.ts (1) | `ft:firstrun:seen:v1` | COMPLIANT | EXCLUDED_BY_DESIGN / FIRST_RUN_RECORD | YES: getStatusSnapshot path with no snapshot (gadget-resolver.ts) | gadget-resolver.ts classifyFirstRun | none | none | none |
| W08_ECL_ACTION_LOG | governance/actionLog.ts (1) | `ecl.audit.actions.<ISO timestamp>.<sha256 hex>` | COMPLIANT | LEGACY_FAMILY / ECL_ACTION_LOG | no: logGovernanceAction has no shipped caller | governance/actionLog.ts verify/list by prefix ecl.audit.actions. | prefix listing | none | none |
| W09_DRIFT_ACK | governance/driftAck.ts (1) | `ecl.drift.ack.<driftId>` | CONDITIONAL: driftId is validated non-empty only; no charset check in code | LEGACY_FAMILY / DRIFT_ACK | no: acknowledgeDrift has no shipped caller | governance/driftAck.ts getAck | none | none | none |
| W10_BASELINE | governance/baselineVersion.ts (1) | `FT_BASELINE_V1` | COMPLIANT | LEGACY_FAMILY / BASELINE | no: setBaseline has no shipped caller | governance/baselineVersion.ts getBaseline (read by riskEngine/governanceAggregator) | none | none | governanceAggregator exports baseline state read-only |
| W11_ATTESTATION | review/attestationLedger.ts (1) | `FT_ATTESTATION_LEDGER_V1` | COMPLIANT | LEGACY_FAMILY / ATTESTATION_LEDGER | no: appendAttestation/sealLedger have no shipped caller | review/attestationLedger.ts read (exportPipeline, governanceAggregator) | none | none | governance export pipeline reads it |
| W12_HASH_CHAIN_ENTRIES | governance/hashChain.ts (3) | `ft:chain:v2:e:<10-digit index>` | COMPLIANT | GOVERNED_PREFIX / CHAIN | YES: ft_getDashboardState_v1 RUN_ACCESS_REVIEW (ft_runAccessIntelligence_v1) | governance/hashChain.ts readChain/verify; ft_deleteSnapshots_v1.ts membership | chain head (W12B) | migration of FT_SNAPSHOT_CHAIN_V1 to ft:chain:v2 (migrateLegacyChain) | governance export reads the chain |
| W12B_HASH_CHAIN_HEAD | governance/hashChain.ts (5) | `ft:chain:v2:head; delete of the legacy FT_SNAPSHOT_CHAIN_V1 record` | COMPLIANT | POINTER / CHAIN | YES: ft_getDashboardState_v1 RUN_ACCESS_REVIEW | governance/hashChain.ts; ft_deleteSnapshots_v1.ts (bound by value hash, deleted last) | is the chain index | FT_SNAPSHOT_CHAIN_V1 is only deleted here (migrated by migrateLegacyChain) | none |
| W13_RETENTION_COMMIT | infra/retention.ts, resolvers/ft_runAccessIntelligence_v1.ts (3) | `ft:snapshot:governance:<epoch ms>, ft:snapshot:last:v1, ft:snapshot:index:v1, ft:snapshot:latest:governance (one atomic transaction, 90 day TTL)` | COMPLIANT | GOVERNED_PREFIX / SNAPSHOT | YES: ft_getDashboardState_v1 RUN_ACCESS_REVIEW | infra/retention.ts readLive/liveHistory; getStatusSnapshot; export resolvers (ft_exportAccessPack_v1) | ft:snapshot:index:v1 (history index), ft:snapshot:last:v1 and ft:snapshot:latest:governance (pointers) | none | ft_exportAccessPack_v1 exports the snapshots |
| W14_RETENTION_PURGE | infra/retention.ts (1) | `delete of expired ft:snapshot:governance:<epoch ms> found by prefix query` | COMPLIANT | GOVERNED_PREFIX / SNAPSHOT | YES: purgeExpiredSnapshots at the end of a collection | infra/retention.ts query beginsWith ft:snapshot:governance: | none | none | none |
| W15_POINTERS_SEED | lifecycle/seedSnapshot.ts (2) | `ft:snapshot:last:v1` | COMPLIANT | POINTER / POINTER_KEYS | YES: debugSnapshotState / dashboard first-run seed (lifecycle/seedSnapshot.ts) | infra/retention.ts readLive; gadget-resolver.ts ft_getSnapshotAnchor_v1 | is itself a pointer | none | none |
| W16_INSTALL_MARKER | lifecycle/seedSnapshot.ts (1) | `ft:install:marker:v1` | COMPLIANT | EXCLUDED_BY_DESIGN / INSTALL_SETTINGS | YES: debugSnapshotState / first-run seed | gadget-resolver.ts ft_getInstallMarker_v1 | none | none | none |
| W17_V565_JOBS | jobs/v565/jobStatus.ts (3) | `ft:v565:job:{status\|failureExport\|meta}:<jobId>` | CONDITIONAL: jobId is generated internally; no charset check in code | LEGACY_FAMILY / V565_JOBS | no: setJobStatus/setJobMeta are called only by snapshotMasterEnqueueAdapter (no shipped caller) | jobs/v565/jobStatus.ts getJobStatus/getJobMeta | none | none | none |
| W18_V565_PROBE | jobs/v565/snapshotMasterEnqueueAdapter.ts (2) | `ft:v565:adapter:probe (written and deleted)` | COMPLIANT | LEGACY_FAMILY / V565_JOBS | no: enqueueSnapshotMaster has no shipped caller | same function (read-back) | none | none | none |
| W19_PHASE4 | phase4/timeline.ts (3) | `phase4:timeline:<cloudId>, phase4:scheduler:<cloudId>, phase2:metrics:<cloudId>` | CONDITIONAL: cloudId is the Forge-supplied site UUID; not sanitised in code | LEGACY_FAMILY / PHASE4_TIMELINE | no: appendChanges/updateSchedulerState/updateMetricsSnapshot have no shipped caller | phase4/timeline.ts getTimeline (read by generateTrustSnapshot, sellabilityPanels) | none | none | trust snapshot reads the timeline |
| W20_PHASE6_LOCK | phase6/distributed_lock.ts (2) | `snapshot_lock:<tenantId>:<snapshotType>:<window ISO> (TTL lock)` | CONDITIONAL: tenantId from the caller; window is ISO-8601 | LEGACY_FAMILY / PHASE6_SNAPSHOTS | no: no registered resolver reaches createSnapshotLock | phase6/distributed_lock.ts | none | none | none |
| W21_PHASE6_STORAGE | phase6/snapshot_storage.ts (7) | `<tenantId>:phase6_{snapshot_run\|snapshot\|snapshot_index\|retention_policy\|retention_origin}:... built by shared/storageKey.makeStorageKey (segments validated against ^[A-Za-z0-9._-]+$, fail closed)` | COMPLIANT | LEGACY_FAMILY / PHASE6_SNAPSHOTS | no: SnapshotStorage/SnapshotRunStorage are not reached by a registered resolver (createGovernanceSnapshotNow is not defined in gadget-resolver.ts) | phase6/snapshot_storage.ts (get, list by prefix) | phase6_snapshot_index | retention reconciliation marker (phase6_retention_origin) | none |
| W22_FIRST_SNAPSHOT_META | resolvers/ensureFirstSnapshot.ts (1) | `snapshot:meta:<tenantKey> (tenantKey = installationId else cloudId)` | CONDITIONAL: tenantKey is installationId or the cloudId UUID in a Forge Jira context; resolveTenantKey also falls back to siteUrl/hostUrl, which would contain "/" (not expected in a Jira context that carries cloudId; UNVERIFIED hosted) | LEGACY_FAMILY / FIRST_SNAPSHOT_META | YES: ensureFirstSnapshot (administrator) | resolvers/ensureFirstSnapshot.ts readSnapshotStatus | none | none | none |
| W23_DELETION_MACHINERY | resolvers/ft_deleteSnapshots_v1.ts (10) | `ft:delete:token:v1, ft:delete:progress:v1, ft:delete:job:v1` | COMPLIANT | OPERATIONAL / DELETION_RECORDS | YES: ft_deleteSnapshots_v1 | resolvers/ft_deleteSnapshots_v1.ts | none | none | none |
| W24_DELETION_DELETES | resolvers/ft_deleteSnapshots_v1.ts (4) | `delete of the authorised key list (value-hash bound); historical t/... keys are deleted one by one with a structured outcome (shared/outcome.ts attempt)` | COMPLIANT | OPERATIONAL / DELETION_RECORDS | YES: ft_deleteSnapshots_v1 | same | none | none | none |
| W25_MONITORING_CONFIG_REMOVED |  (0) | `phase2.config.webhooks, phase2.config.allowedDomains (written by 3.0.0 and Hotfix4 saveMonitoringConfig; the resolver is REMOVED from the shipped runtime)` | COMPLIANT | LEGACY_FAMILY / MONITORING_CONFIG | no: none: getMonitoringConfig and saveMonitoringConfig are no longer registered (hotfix5) | none in the shipped graph | none | none | none |
| W26_COLLECTION | status/collectSnapshotCore.ts (7) | `ft:collect:v1:<sha256(tenantKey)[0:16]>:snapshots:{byId:<snapshotId>\|latestId\|latestAtUtc\|lastSuccessUtc\|count\|lastError} (was t/<hash>/snapshots/... in 3.0.0)` | COMPLIANT | LEGACY_FAMILY / COLLECTION_SNAPSHOTS | YES: refreshNow (administrator): resolvers/refreshNow.ts -> status/collectSnapshotCore.ts | collectSnapshotCore.ts (read-back of byId, read of count); no other reader in the shipped graph | count and latestId act as the index | historical slash keys t/<hash>/snapshots/... written by 3.0.0: direct-read probe in resolvers/ft_deleteSnapshots_v1.ts | none (no shipped export reads these records) |
| W27_STATUS_SNAPSHOT | status/statusStorage.ts (1) | `statusSnapshot:<sanitizeKey(tenant)>` | COMPLIANT | LEGACY_FAMILY / STATUS_SNAPSHOTS | YES: getStatusSnapshot (any viewer) | status/statusStorage.ts getStatusSnapshot | none | none | getStatusSnapshot returns it to the UI |
| W28_ENTITY_LOCK | infra/kvlock.ts (3) | `custom entity ftlock, id scan (lease record: owner, generation, timestamps, purpose)` | COMPLIANT | EXCLUDED_BY_DESIGN / ENTITY_LOCK | YES: acquireLock/releaseLock (collection and deletion) | infra/kvlock.ts | none | none | none |

Notes per writer (only where there is something to say):

- **W01_STATUS_LEDGER**: storageSetJson is the only caller of backbone/storage.ts:20 inside the shipped graph
- **W07_FIRST_RUN_SEEN**: Holds one ISO timestamp; the deletion header documents first-run records as not touched (no evidence)
- **W14_RETENTION_PURGE**: Deletes only; no record is created
- **W16_INSTALL_MARKER**: Installation setting; the deletion header documents ft:install:* as not touched. Holds a seed marker, not evidence
- **W23_DELETION_MACHINERY**: Authorised key list and hashes only, no evidence content; removed when the deletion completes, TTL otherwise
- **W24_DELETION_DELETES**: Deletes only; no record is created
- **W25_MONITORING_CONFIG_REMOVED**: Credential-bearing monitoring configuration written by earlier versions; now covered by delete-all (family MONITORING_CONFIG, exact keys). No shipped code can recreate it.
- **W28_ENTITY_LOCK**: Coordination lease, no evidence. Entity key is held to the same documented key format

## 4. Findings of this pass

1. **W26 `refreshNow` wrote slash keys (fixed here).** Production 3.0.0 and Hotfix4 wrote `t/<sha256(tenantKey)[0:16]>/snapshots/{byId/<id>,count,latestId,latestAtUtc,lastSuccessUtc}` (and `lastError`). A forward slash is outside the documented class and no delete-all family covered `t/`, so a delete-all after `refreshNow` reported `DELETED`/`PROVEN` while those records stayed (simulated store). This build writes `ft:collect:v1:<hash16>:snapshots:...` (all separators are `:`), declares the prefix as delete-all family `COLLECTION_SNAPSHOTS`, and reads/writes/indexes the same fields (`count`, `latestId`, `byId`, read-back verification) as before. Nothing in the shipped graph reads these records except the collection itself (the UI reads `statusSnapshot:`), so no reader or export needed a change.
2. **W25 monitoring configuration (fixed in this candidate).** Keys `phase2.config.webhooks` and `phase2.config.allowedDomains` (administrator-entered allowed domains and Slack/generic webhook URLs, credential-bearing) were written by `saveMonitoringConfig` and were outside every delete-all family. They are now the family `MONITORING_CONFIG` (exact keys, `writerLive` false) covered by delete-all, and `getMonitoringConfig`/`saveMonitoringConfig` are no longer registered, so no shipped code can recreate them. A secure replacement is a separate work item.
3. **W22 `snapshot:meta:<tenantKey>`, W04, W09, W17, W19, W20 are CONDITIONAL** on identifiers the platform or caller supplies (cloudId UUID, installationId, driftId, jobId). The only identified way to leave the class is `resolveTenantKey`'s `siteUrl`/`hostUrl` fallback (would contain `/`), not expected in a Jira context that carries `cloudId` (hosted behaviour UNVERIFIED). The test store now rejects such a key loudly.
4. **Several families have no live writer** (`writerLive` false): block ledger, verify audit, action log, drift acknowledgement, baseline, attestation ledger, v565 jobs, phase 4 timeline, phase 6 snapshots. They can still hold data written by earlier versions, so delete-all keeps covering them.
5. **Collection and deletion do not share a lock for `refreshNow`.** `collectSnapshotCore` takes no collection lock and does not check for an open deletion job (unchanged, outside this hotfix). A record written during a deletion is found by the final sweep of the new prefix and reported as `RECORDS_OUTSIDE_AUTHORISATION` (PARTIAL), never as DELETED.

## 5. Files with storage calls outside the shipped closure (not reachable from `gadget-resolver.handler`)

| File | Storage call sites |
|---|---|
| `src/admin/admin_page_loader.ts` | 1 |
| `src/audit/audit_events.ts` | 1 |
| `src/auth/oauth_handler.ts` | 1 |
| `src/backbone/lock.ts` | 2 |
| `src/backbone/scheduler.ts` | 1 |
| `src/backbone/sentinel.ts` | 1 |
| `src/continuous-drift/detector.ts` | 5 |
| `src/continuous-drift/health.ts` | 1 |
| `src/coverage_matrix.ts` | 2 |
| `src/crypto/tenantSecret.ts` | 3 |
| `src/drift/drift_state.ts` | 1 |
| `src/evidence/evidence_store.ts` | 2 |
| `src/evidence_storage.ts` | 2 |
| `src/governance/reviewSeal.ts` | 1 |
| `src/jira_ingest.ts` | 1 |
| `src/jobs/v565/snapshotScheduleKickoff.ts` | 8 |
| `src/milestone1/storage.ts` | 6 |
| `src/ops/heartbeat_recorder.ts` | 3 |
| `src/ops/metrics.ts` | 1 |
| `src/output/output_store.ts` | 3 |
| `src/phase4/phase4_evidence_backfill.ts` | 1 |
| `src/phase8/metrics_storage.ts` | 5 |
| `src/resolvers/getOperationalState.ts` | 2 |
| `src/scheduled/config_visibility_scheduler.ts` | 3 |
| `src/scheduled/perf_signals_scheduler.ts` | 2 |
| `src/scheduled/phase5_scheduler.ts` | 5 |
| `src/scheduled/scheduler_state.ts` | 5 |
| `src/security/tenant_storage.ts` | 2 |
| `src/status/runLedger.ts` | 1 |
| `src/storage.ts` | 4 |
| `src/storage/lock.ts` | 2 |
| `src/storage/ringBuffer.ts` | 1 |

## 6. Historical slash keys written by 3.0.0

Pattern: `t/<sha256(tenantKey)[0:16]>/snapshots/{byId/<snapshotId>,count,latestId,latestAtUtc,lastSuccessUtc,lastError}`.

Handling (`src/resolvers/ft_deleteSnapshots_v1.ts`, `probeHistoricalSlashKeys`):

- Never written by this build, **never listed by prefix** (no `beginsWith('t/')` query) and never deleted blindly.
- For each candidate tenant hash (installationId, cloudId and the other identity tokens of the request, hashed exactly as 3.0.0 did), the five fixed keys `count`, `latestId`, `latestAtUtc`, `lastSuccessUtc`, `lastError` are **read directly, each inside try/catch**; when `latestId` is a well-formed `snap_` id its `byId/<id>` key is read too.
- A key that reads back present joins the authorised key list (bound to the hash of its value) and is deleted **individually inside try/catch** (never in a batch); a deletion the platform refuses counts as failed (PARTIAL).
- Outcome: `CLEAR` (all fixed keys absent) and `KNOWN_COMPLETE` (count is 1, the one `byId` record named by `latestId` is present, no `lastError`) allow `DELETED`/`PROVEN`. Anything else is `UNVERIFIABLE`: a read the platform refuses, a count above 1 (older ids cannot be named without listing), a `lastError` record, a malformed `latestId`. Then the result is `DELETED_IDENTIFIED` with `reasonCode: LEGACY_SLASH_KEYS_NOT_VERIFIABLE` and `completeness: IDENTIFIED_ONLY`, never `DELETED`/`PROVEN`. The probe result is bound into the confirmation fingerprint and re-run at the end; a record found at the end that was not authorised is kept and reported (`RECORDS_OUTSIDE_AUTHORISATION`). A job opened by code that did not probe (Hotfix4/3.0.0 job record) can never finish as PROVEN.
- Residual: `CLEAR` rests on the five fixed keys. A refresh that died between writing a `byId` record and writing any of the metadata keys or `lastError` would leave a record this probe cannot see. That window is a few milliseconds inside one invocation; it is accepted and disclosed, and the hosted observation S7 is meant to establish what the platform does with these keys at all.

## 7. Keeping the inventory true

Run `npx vitest run --maxWorkers=1 tests/hotfix_r77/storage_writer_inventory_r77.test.ts`. A new storage call site fails the test with its id; add it to the JSON with a writer entry (pattern, sample keys in the documented class, family or exclusion, readers) and regenerate this table. The test store (`tests/__mocks__/kvs-fake.ts`) additionally rejects any key outside the documented format at run time, so a writer that builds such a key fails in every suite that exercises it.
