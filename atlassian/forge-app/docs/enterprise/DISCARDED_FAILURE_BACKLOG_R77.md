# Discarded-failure backlog (R77 silent-failure controls)

Status: RATCHETED BASELINE, generated from `atlassian/forge-app/tools/audit/v3_1/allowlists/silent_failure_ast_baseline_r77.json` (do not edit the table by hand: run
`node tools/audit/v3_1/lib/silent_failure_ast_baseline.mjs --update` from `atlassian/forge-app`, then assess every new site; `tests/audit_scanner/silent_failure_ast_ratchet_r77.test.ts` fails on a new site, on growth, and on a stale document).

Total sites: 152

## What a "site" is, and what this list is NOT

A site is a failure handler (a catch clause, `.catch(fn)`, the rejection argument of `.then(ok, fn)`) in shipped source (`src/**`, excluding the browser bundle `src/gadget-ui` and tests) in which the strengthened detector
(`tools/audit/v3_1/lib/silent_failure_ast.mjs`) finds no ACCOUNTING for the failure. Accounting is a data-flow property: a throw; a returned value that signals the failure or is a computed recovery value
(never a constant, never a false-success claim); state outside the handler that is READ somewhere; a call that receives or records the failure. Variable declarations, assignments to handler-local variables, logging
and calls that do not touch the failure are not accounting.

* It is an ADDITIVE static check, not a proof of absence of silent failure. It has no type information and no cross-file resolution; an imported named handler, a method on a parameter and state reachable through `this` are accepted on trust.
* A site on this list is a place to LOOK, not a confirmed defect. Many are typed fail-closed answers (null / UNREADABLE / NOT_ENUMERABLE) that the caller is documented to check; the detector cannot see the caller. Where the source carries a reviewed
  `AUDIT-ALLOW` reason the site is priority P2 at most. One detector limit is recorded as an accepted false positive (pumpMaintenance cache eviction).
* These sites are NOT blockers. They are held by a ratchet (the count can only fall). Only the files in `allowlists/silent_failure_ast_scope.txt` are hard Phase 10 failures.
* The figure "39 remaining" quoted from the hotfix5 line does not reproduce in this lineage: here the pre-hotfix5 deletion chain is still present and the strengthened detector enumerates 221 sites (the unstrengthened hotfix5 detector finds 194 on the same tree).

## Priority

| Priority | Meaning | Sites |
|---|---|---|
| P0 | Confirmed defect fixed in this change (failing-first test) | 2 fixed, not in the baseline |
| P1 | Evidence / export / deletion / licence / security / audit path, reachable from a manifest handler, no reviewed justification: could cause false completion, lost evidence, a wrong entitlement or a security decision if a caller mishandles the typed answer | 0 |
| P2 | Same paths WITH a reviewed AUDIT-ALLOW reason or a parse/read helper, evidence-completeness gaps, scheduler and pipeline state (stale or missing scheduled evidence) | 20 |
| P3 | Stored-data read / index / resolver fallbacks, installation id, status tiles, telemetry and UI cosmetics, and code not reachable from a manifest handler | 112 |
| P4 | Test-environment import fallbacks, standalone scripts, accepted detector false positive | 20 |

## P0: fixed in this change

| Site | Consequence before | Fix and proof |
|---|---|---|
| `src/infra/kvlock.ts` acquireLock, lost-race read-back | When the conditional take-over failed and the lock record then could not be read back, the failure was swallowed (`.catch(() => undefined)`) and the caller was told HELD, i.e. "another collection or deletion is running", which was never observed. | Read-back goes through `attempt()`; an unreadable record is `UNAVAILABLE`. Test `tests/runtime/silent_failure_controls_r77.test.ts` (fails on the previous code). File added to the hard scope list. |
| `src/resolvers/ft_deleteSnapshots_v1.ts` tranche closure, progress record | The tranche resume-cursor record was deleted in a catch that ignored failure; if it survived, the tranche was still reported `TRANCHE_DELETED` although a stored record outlived the deletion. | Deleted through `attempt()`; a failure returns PARTIAL / FINALISE_FAILED and leaves the job open for the next run. Test in `tests/retention/protocol.test.ts` (fails on the previous code). |

## Fixed from P1 in the SF-P1 change (48 sites removed from the baseline, none left)

Each fix returns an explicit structured outcome (typed result / sentinel with a code) that is read by the caller or surfaced in the response; none adds a waiver or touches the detector. Failing-first tests are named.

| Site (function) | Outcome now | Test |
|---|---|---|
| `infra/retention.ts` purgeExpiredSnapshots | `purgeExpiredSnapshotsOutcome` returns `{status:'OK'\|'FAILED', removed, code?}`; the access-scan resolver consumes it (warn marker on FAILED); the count wrapper is unchanged | `tests/retention/purge_outcome_sf_r77.test.ts` |
| `infra/enterprise/auditStore.ts` append | the dead `unattributed` flag is now returned (`unattributed: true` on an APPENDED result whose binding failed) | `tests/runtime/auditAppendUnattributedSfR77.test.ts` |
| `infra/enterprise/auditStore.ts` clearIntent, countPending, pendingCountOrNull, headAsOf | `clearIntent` returns `{ok}\|{ok:false, code:'INTENT_NOT_CLEARED'}`; the pending counters and `headAsOf` are built on typed outcomes (public null contract unchanged) | `tests/runtime/auditStoreSilentFailureSfR77.test.ts` |
| `infra/enterprise/auditStore.ts` scrubAttribution | an unparseable link cell is counted as `unreadable` (added to the erasure job's conflicts) instead of skipped silently | same test |
| `infra/enterprise/auditCallSite.ts` withMandatoryAudit | when the FAILED event could not be persisted the intent is KEPT so reconcile records it (previously it was cleared, losing the event) | same test |
| `infra/enterprise/licenseApiAdapter.ts` hold | a failed cooldown extension after HTTP 429 is reported in the reason (`HTTP_429_COOLDOWN_NOT_EXTENDED`) | `tests/domain/enterprise/licenceHoldFailureSfR77.test.ts` |
| `resolvers/ft_deleteSnapshots_v1.ts` keyStore, handle | the dead `keyStoreError` / `signingInfoError` stores are gone; the preview returns `receiptSigningUnavailableCode` (from the key store, `info()` or `readError()`) | `tests/runtime/deleteSnapshotsSilentFailureSfR77.test.ts` |
| `resolvers/ft_deleteSnapshots_v1.ts` directLite, pass, verifyStage x2 | failed re-deletes (`redeleteFailed`, `lateDeleteFailed`) and failed verification-state saves (`stateSaved:false`, `stateSaveCode`) are carried in the response; receipts are unchanged | `tests/runtime/deleteVerifyFailuresSfR77.test.ts` |
| `security/resolveTenantKey.ts` resolveTenantKeyOrNull | `resolveTenantKeyOutcome` returns `{ok:false, code}` | `tests/security/silentFailureOutcomesSfR77.test.ts` |
| `shared/snapshotIntegrity.ts` computeSnapshotIntegrityHash | `computeSnapshotIntegrityOutcome` returns `{ok:false, code}` | same test |
| `infra/enterprise/exportSource.ts` load | a signing key that cannot be READ yields unsigned reason `SIGNING_KEY_READ_FAILED` (was the generic no-key reason); a key-history write failure and unreadable ledger heads / pending counters are returned as `diagnostics` of the load result | `tests/domain/enterprise/reporting/runtimeE/exportSourceCoverage.test.ts` |
| `infra/enterprise/deletionVerification.ts` count, countSecretsPresent, countAuthorisedRunKeys, directVerifyKeys, enumeratePopulation | `*Outcome` forms carry codes; `PopulationCounts.codes` names unenumerable families; `directVerifyKeys` returns `unreadable` | `tests/mutation_controls/deletionVerificationSfR77.test.ts` |
| `infra/enterprise/customerVerificationPolicy.ts` changeAttributionSealingOf, proposeVerificationPolicy x2 | an unreadable link store is `UNREADABLE` (public attribution mapping unchanged); an orphan link that could not be erased is reported (`ORPHAN_LINK_NOT_ERASED` / `orphanLinkNotErased` on the thrown error) | `tests/runtime/verificationPolicySilentFailureSfR77.test.ts` |
| `infra/enterprise/packCoverageWiring.ts` migrationPending, packHeadsReader x2, chainSegmentReader, createPackCoverageDeps, signingMaterial, createSigningKeyView | heads reader returns `unknown` codes; chain reader returns `{unavailable:'CHAIN_SEGMENT_READ_FAILED'}` (the section reason in the signed manifest); `signingMaterial` propagates a read failure; `packCoverageDepsOutcome` explains missing deps; key view marks a throwing key store KEY_UNREADABLE | `tests/runtime/packCoverageWiringSilentFailureSfR77.test.ts` |
| `infra/enterprise/remediationActorErasure.ts` unattributeRecordKey | an unparseable record cell is counted in `recordsUnreadable` | `tests/runtime/actorErasureUnreadableRecordSfR77.test.ts` |
| `infra/enterprise/freeTextRedactionService.ts` resumePendingRedactions | a failed item resume is an explicit UNREADABLE result (counted as still pending; behaviour unchanged) | existing redaction suites |
| `infra/enterprise/shardedEvidenceDocument.ts` evidenceDocument | `evidenceDocumentOutcome` returns `{ok:false, code}` | `tests/runtime/shardedEvidenceOutcomeSfR77.test.ts` |
| `domain/enterprise/auditRetention.ts` parseRetentionStats | `parseRetentionStatsOutcome` returns `OK`/`ABSENT`/`UNREADABLE` with `STATS_SHAPE_INVALID` / `STATS_UNPARSEABLE`; the old function is a wrapper | `tests/runtime/silentFailureRemainingP1SfR77.test.ts` |
| `domain/enterprise/campaigns/priorityIndex.ts` verifyShard | `verifyShardOutcome` returns `{ok:false, code:'SHARD_ABSENT'\|'SHARD_UNPARSEABLE'\|'SHARD_INVALID'}`; the old function is a wrapper | same test |
| `domain/enterprise/campaigns/service.ts` createCampaignAs, assignItem | a throwing attribution `prepare` is `PREPARE_FAILED` and fails closed as `ATTRIBUTION_STORE_UNAVAILABLE` (reason `ATTRIBUTION_PREPARE_FAILED` on create) | `tests/domain/enterprise/campaigns/fingerprintFailClosedR77.test.ts` (existing) |
| `domain/enterprise/legacyMonitoringInventory.ts` inventoryLegacyMonitoringConfig | a value whose size cannot be measured reports shape `UNPARSEABLE` | same new test |
| `domain/enterprise/remediationHistory/history.ts` verifyAttributionBound | a key store that throws yields `ATTRIBUTION_UNVERIFIED` | existing remediation history suites |
| `infra/enterprise/actors.ts` prepare | returns `{status:'PREPARED'\|'SKIPPED'}` or `{status:'FAILED', code}` | same new test |
| `infra/enterprise/attributionMigrationService.ts` migrateOne | an unreadable sealed key is `SKIP:BINDING_KEY_UNAVAILABLE` and is not verified against a null key | existing migration suites |
| `infra/enterprise/deps.ts` attribution | `attributionWriterOutcome` returns `READY` or `FAILED` with a code | existing wiring suites |
| `infra/enterprise/identityWiring.ts` identityErasureExtras, signer | `identityErasureExtrasOutcome` returns `READY` / `NOT_CONFIGURED` / `FAILED` with a code; signer distinguishes `NO_KEY` from `FAILED` | same new test |
| `trust/proofBundleReader.ts` findLatestProofBundleDir | `findLatestProofBundleDirOutcome` returns `FOUND` / `NONE` / `FAILED` with a code; the old function is a wrapper | same new test |

## P1 (0)

No site is left at priority P1. The ratchet still requires every P1 file path to be listed here when a P1 site reappears (a new site gets no priority and fails the ratchet).

Note: The `listOptional` / `safeSet` best-effort listing codes are P2 and not carried into receipt notes yet.

## Fixed from P2 (21 sites removed from the baseline)

| Site (function) | Outcome now | Test |
|---|---|---|
| `core/audit_snapshot/generateTrustSnapshot.ts` generateTrustSnapshot (Phase 4 read) | an unreadable timeline is the issue `PHASE4_TIMELINE_READ_FAILED` (was reported as a missing snapshot) | `tests/runtime/silentFailureP2SnapshotSfR77.test.ts` |
| `jobs/v565/snapshotMasterEnqueueAdapter.ts` enqueueSnapshotMaster | when the FAILED job status cannot be written the thrown error carries `jobStatus=FAILED_NOT_WRITTEN` | same test |
| `infra/enterprise/auditStore.ts` readEntry | `readEntryOutcome` separates ABSENT from UNREADABLE; replay reports `MARKER_EVENT_UNREADABLE` and the head-as-of search `ENTRY_UNREADABLE` (the old codes stay for a missing cell) | `tests/runtime/auditStoreSilentFailureSfR77.test.ts` |
| `infra/enterprise/remediationHistoryReader.ts` readLedger | an unreadable ledger cell makes the item UNAVAILABLE (was read as an item without a ledger) | `tests/runtime/silentFailureP2ReadersSfR77.test.ts` |
| `status/collectSnapshotCore.ts` collectSnapshotCore (error record) | a failed run whose error record could not be stored throws with `errorPersisted:false` | same test |
| `phase4/timeline.ts` detectChanges, updateSchedulerState, updateMetricsSnapshot | `detectChangesOutcome` returns `{ok:false, code}` (the scheduler records a failed run instead of "no changes"); the two writers return `{saved:false, code}`; an unsaved metrics baseline marks the run `PHASE4_METRICS_SNAPSHOT_NOT_SAVED` | `tests/runtime/silentFailureP2StorageSfR77.test.ts` |
| `phase6/distributed_lock.ts` release | returns `{released, code?}` (a failed delete or a lock not held is visible) | same test |
| `phase6/snapshot_storage.ts` storageListByPrefix, listRuns, listSnapshots | `storageListByPrefixOutcome`; list results carry `list_error` (empty list is not proof of absence) and `unreadable_items` | same test |
| `infra/storageWriteGuard.ts` wrapMethod | a method that cannot be wrapped is counted in `guardStats().unwrappedMethods` | same test |
| `infra/enterprise/licenseApiAdapter.ts` safeGet, safeSet | cache read/write faults are appended to the answer's reason (`:CACHE_READ_FAILED`, `:CACHE_WRITE_FAILED`); a healthy cache changes nothing | same test |
| `domain/enterprise/reporting/dashboardService.ts` safe, exportAvailabilityOf | `safeOutcome` returns a value or `{code:READER_FAILED}`; a failed exceptions read makes the risks section `ERROR READER_FAILED` (was: risks shown without the accepted-risk overlay); a failed exportable-run read is `exportAvailability.code = READER_FAILED` with an unknown text (was: no run to export) | `tests/domain/enterprise/reporting/dashboardReaderFailureTyped.test.ts` (2 of 4 fail on the previous code) |
| `infra/enterprise/policyUpgradeService.ts` readDecision | `readDecisionOutcome` returns FOUND / ABSENT / UNREADABLE; a damaged stored decline is reported as `declineRecordStatus: UNREADABLE` in the notice (was: read as never declined) and the gadget says so; the offer is still shown again | `tests/runtime/acceptance/policyUpgradeDeclineReadSfP2.test.ts` (fails on the previous code) |
| `infra/enterprise/inventoryService.ts` read, `changesService.ts` readDesc, `accessIntelService.ts` read, accountCountsOf | `deepDescriptorOutcome` returns OK or UNREADABLE RUN_NOT_READABLE; `accountCountsOf` returns `{unreadable}`; the callers' visible reasons (RUN_NOT_READABLE, unreadable total) are unchanged | `tests/infra/enterprise/deepDescriptorOutcomeSfP2.test.ts`, existing changes / access / drift suites (characterisation, not failing-first) |

## Behaviour change: snapshot run listing (found while fixing P2)

`SnapshotRunStorage.listRuns` built its listing prefix with an empty key segment (`getSnapshotRunKey(tenant, '')`), which the key builder rejects, so it always returned an empty list and the "already ran" idempotency check of `scheduled/snapshot_daily.ts` and `snapshot_weekly.ts` could never see a stored run.
Reachability: `snapshot_daily`, `snapshot_weekly` and `scheduler_daily_dispatcher` are NOT referenced by the shipped `manifest.yml` (its only scheduled trigger is the enterprise collection pump) nor imported by any shipped entry module; they are reachable only from non-shipped legacy code and tests.
Fix: a tenant-bound prefix builder (`getSnapshotRunKeyPrefix`, same style as `getSnapshotKeyPrefix`). A second same-day (or same-week) run is now skipped with `skipped: 'ALREADY_RAN'`. When the listing itself fails (`list_error`), the handlers record `IDEMPOTENCY_CHECK_UNAVAILABLE` (warning plus `idempotencyCheck` / `idempotencyCode` in the result) and run anyway: capturing evidence beats silently missing it, and a duplicate run is keyed. Test: `tests/runtime/snapshotIdempotencyListRunsSfR77.test.ts`.

## P2 (20)

| Site | Shape | Note |
|---|---|---|
| `src/domain/enterprise/campaigns/priorityIndex.ts` parseManifest `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/domain/enterprise/exceptions/ledgerStore.ts` decodeCursor `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/domain/enterprise/identityErasure.ts` parseErasureState `#1` | EMPTY_RETURN | reviewed AUDIT-ALLOW reason present in source |
| `src/domain/enterprise/remediationDiscovery/service.ts` decodeListCursor `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/domain/enterprise/remediationHistory/history.ts` parseHead `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/domain/enterprise/reporting/scopedExtractSigning.ts` parse `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/domain/enterprise/shardedEvidence.ts` parseEnvelope `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/infra/enterprise/actors.ts` stable `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/infra/enterprise/attributionStore.ts` get `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/infra/enterprise/auditStore.ts` parsePending `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/infra/enterprise/decisionLinkMigrationService.ts` peekKey `#1` | EMPTY_RETURN | reviewed AUDIT-ALLOW reason present in source |
| `src/infra/enterprise/extendedDatasetCollector.ts` body `#1` | EMPTY_RETURN | reviewed AUDIT-ALLOW reason present in source |
| `src/infra/enterprise/freeTextDiscovery.ts` parse `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/infra/enterprise/identityConsentStore.ts` readConsentSafe `#1` | EMPTY_RETURN | reviewed AUDIT-ALLOW reason present in source |
| `src/infra/enterprise/provisionedSigningSeed.ts` provisionedFingerprint `#1` | EMPTY_RETURN | reviewed AUDIT-ALLOW reason present in source |
| `src/infra/enterprise/remediationActorErasure.ts` safeParse `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/resolvers/ft_deleteSnapshots_v1.ts` listOptional `#1` | EMPTY_HANDLER | reviewed AUDIT-ALLOW reason present in source |
| `src/resolvers/ft_deleteSnapshots_v1.ts` runBatchCore `#1` | EMPTY_HANDLER | reviewed AUDIT-ALLOW reason present in source |
| `src/resolvers/ft_runAccessIntelligence_v1.ts` handler `#1` | EMPTY_HANDLER | reviewed AUDIT-ALLOW reason present in source |
| `src/status/collectSnapshotCore.ts` collectSnapshotCore `#1` | EMPTY_HANDLER | COLLECTION STATUS |

## P3 (112 sites in 48 files)

| File | Sites | Shapes | Class |
|---|---|---|---|
| `src/access-review/locks.ts` | 1 | EMPTY_HANDLER | not reachable from any manifest handler by the static import graph |
| `src/admin/admin_page_loader.ts` | 5 | EMPTY_RETURN, CONSTANT_RETURN | TELEMETRY / UI / DIAGNOSTICS |
| `src/admin/phase5_admin_page.ts` | 1 | LOG_ONLY | TELEMETRY / UI / DIAGNOSTICS |
| `src/auth/oauth_handler.ts` | 1 | EMPTY_RETURN | not reachable from any manifest handler by the static import graph |
| `src/backfill_selector.ts` | 2 | EMPTY_RETURN | not reachable from any manifest handler by the static import graph |
| `src/continuous-drift/detector.ts` | 1 | LOG_ONLY | not reachable from any manifest handler by the static import graph |
| `src/continuous-drift/health.ts` | 2 | LOG_ONLY | TELEMETRY / UI / DIAGNOSTICS |
| `src/continuous-drift/scheduled.ts` | 2 | LOG_ONLY | not reachable from any manifest handler by the static import graph |
| `src/domain/enterprise/reporting/exportMultipart.ts` | 1 | EMPTY_RETURN | not reachable from any manifest handler by the static import graph |
| `src/enterprise/installation.ts` | 2 | LOG_ONLY | INSTALLATION ID / AUDIT-VERIFY STATE |
| `src/enterprise/lifecyclePanel.ts` | 1 | LOG_ONLY | TELEMETRY / UI / DIAGNOSTICS |
| `src/enterprise/scheduled.ts` | 1 | EMPTY_RETURN | TELEMETRY / UI / DIAGNOSTICS |
| `src/enterprise/snapshotFrequency.ts` | 3 | EMPTY_RETURN, NON_ACCOUNTING_STATEMENTS, CONSTANT_RETURN | TELEMETRY / UI / DIAGNOSTICS |
| `src/enterprise/storageMetrics.ts` | 4 | LOG_ONLY, NON_ACCOUNTING_STATEMENTS | TELEMETRY / UI / DIAGNOSTICS |
| `src/enterprise/timeline.ts` | 2 | NON_ACCOUNTING_STATEMENTS, LOG_ONLY | TELEMETRY / UI / DIAGNOSTICS |
| `src/enterprise/verifyAudit.ts` | 2 | CONSTANT_RETURN | INSTALLATION ID / AUDIT-VERIFY STATE |
| `src/evidence/evidenceVault.ts` | 5 | EMPTY_RETURN, CONSTANT_RETURN, EMPTY_HANDLER | not reachable from any manifest handler by the static import graph |
| `src/gadget-resolver.ts` | 7 | EMPTY_RETURN, LOG_ONLY, EMPTY_HANDLER | RESOLVER READ |
| `src/index.ts` | 1 | LOG_ONLY | SECURITY CONTROL FAILS OPEN |
| `src/infra/enterprise/workspaceEventsSource.ts` | 1 | EMPTY_RETURN | not reachable from any manifest handler by the static import graph |
| `src/ingest.ts` | 2 | LOG_ONLY | not reachable from any manifest handler by the static import graph |
| `src/ingest_timeline.ts` | 3 | EMPTY_RETURN, LOG_ONLY | not reachable from any manifest handler by the static import graph |
| `src/jobs/v565/snapshotScheduleKickoff.ts` | 1 | EMPTY_HANDLER | not reachable from any manifest handler by the static import graph |
| `src/ops/cadence_gate.ts` | 1 | CONSTANT_RETURN | TELEMETRY / UI / DIAGNOSTICS |
| `src/ops/handler_wrapper.ts` | 1 | LOG_ONLY | TELEMETRY / UI / DIAGNOSTICS |
| `src/ops/heartbeat_recorder.ts` | 4 | LOG_ONLY, EMPTY_RETURN | TELEMETRY / UI / DIAGNOSTICS |
| `src/phase7/drift_storage.ts` | 1 | EMPTY_RETURN | not reachable from any manifest handler by the static import graph |
| `src/phase7/pagination_utils.ts` | 1 | EMPTY_RETURN | not reachable from any manifest handler by the static import graph |
| `src/pipelines/daily_pipeline.ts` | 3 | EMPTY_HANDLER, UNREAD_VARIABLE | not reachable from any manifest handler by the static import graph |
| `src/pipelines/weekly_pipeline.ts` | 3 | EMPTY_HANDLER, UNREAD_VARIABLE | not reachable from any manifest handler by the static import graph |
| `src/probes/asapp_shape_probe.ts` | 3 | EMPTY_HANDLER, NON_ACCOUNTING_STATEMENTS, LOG_ONLY | TELEMETRY / UI / DIAGNOSTICS |
| `src/readiness_gate.ts` | 2 | EMPTY_RETURN, CONSTANT_RETURN | not reachable from any manifest handler by the static import graph |
| `src/resolvers/enterprise/modules/remediation.ts` | 1 | CONSTANT_RETURN | RESOLVER READ |
| `src/resolvers/getBuildInfo.ts` | 1 | LOG_ONLY | RESOLVER READ |
| `src/resolvers/getOperationalState.ts` | 1 | EMPTY_HANDLER | RESOLVER READ |
| `src/resolvers/getSnapshotVariant.ts` | 1 | LOG_ONLY | RESOLVER READ |
| `src/run_ledgers.ts` | 4 | EMPTY_RETURN, LOG_ONLY | not reachable from any manifest handler by the static import graph |
| `src/scheduled/config_visibility_scheduler.ts` | 4 | LOG_ONLY | not reachable from any manifest handler by the static import graph |
| `src/scheduled/perf_signals_scheduler.ts` | 2 | LOG_ONLY | not reachable from any manifest handler by the static import graph |
| `src/scheduled/phase4_scheduler.ts` | 1 | EMPTY_RETURN | not reachable from any manifest handler by the static import graph |
| `src/scheduled/phase5_scheduler.ts` | 6 | LOG_ONLY, EMPTY_RETURN, UNREAD_VARIABLE | not reachable from any manifest handler by the static import graph |
| `src/scheduled/scheduler_state.ts` | 5 | LOG_ONLY, EMPTY_HANDLER, EMPTY_RETURN | not reachable from any manifest handler by the static import graph |
| `src/scheduled/token_refresh_scheduler.ts` | 2 | LOG_ONLY, EMPTY_RETURN | not reachable from any manifest handler by the static import graph |
| `src/shared/evidenceMetrics.ts` | 1 | EMPTY_RETURN | not reachable from any manifest handler by the static import graph |
| `src/status/runCollection.ts` | 2 | NON_ACCOUNTING_STATEMENTS, LOG_ONLY | not reachable from any manifest handler by the static import graph |
| `src/status/runLedger.ts` | 1 | CONSTANT_RETURN | not reachable from any manifest handler by the static import graph |
| `src/storage/ringBuffer.ts` | 2 | CONSTANT_RETURN, EMPTY_RETURN | not reachable from any manifest handler by the static import graph |
| `src/storage_index.ts` | 8 | LOG_ONLY, EMPTY_RETURN | not reachable from any manifest handler by the static import graph |

## P4 (20 sites in 12 files)

| File | Sites | Shapes | Class |
|---|---|---|---|
| `src/aggregation/daily.ts` | 2 | EMPTY_HANDLER | TEST / ENVIRONMENT FALLBACK |
| `src/aggregation/weekly.ts` | 2 | EMPTY_HANDLER | TEST / ENVIRONMENT FALLBACK |
| `src/infra/enterprise/pumpMaintenance.ts` | 1 | NON_ACCOUNTING_STATEMENTS | DETECTOR LIMIT (accepted false positive): the handler only e |
| `src/ingest_timeline.ts` | 2 | EMPTY_HANDLER | TEST / ENVIRONMENT FALLBACK |
| `src/pipelines/daily_pipeline.ts` | 1 | EMPTY_HANDLER | TEST / ENVIRONMENT FALLBACK |
| `src/pipelines/weekly_pipeline.ts` | 1 | EMPTY_HANDLER | TEST / ENVIRONMENT FALLBACK |
| `src/readiness_gate.ts` | 1 | EMPTY_HANDLER | TEST / ENVIRONMENT FALLBACK |
| `src/retention/cleanup.ts` | 2 | EMPTY_HANDLER | TEST / ENVIRONMENT FALLBACK |
| `src/run_ledgers.ts` | 1 | EMPTY_HANDLER | TEST / ENVIRONMENT FALLBACK |
| `src/scheduled/scheduler_state.ts` | 2 | EMPTY_HANDLER | TEST / ENVIRONMENT FALLBACK |
| `src/storage_debug.ts` | 3 | EMPTY_HANDLER | TEST / ENVIRONMENT FALLBACK |
| `src/storage_index.ts` | 2 | EMPTY_HANDLER | TEST / ENVIRONMENT FALLBACK |

## Method and verification

* Detector negative controls: `tests/audit/silent_failures_fixtures_r77.test.ts` (33 concealed forms that must FAIL the scan, run through the real phase 10 script; the earlier hotfix5 detector misses 31 of them). The 15 original unsafe and 8 original accepted fixtures are unchanged.
* Ratchet: `tests/audit_scanner/silent_failure_ast_ratchet_r77.test.ts`.
