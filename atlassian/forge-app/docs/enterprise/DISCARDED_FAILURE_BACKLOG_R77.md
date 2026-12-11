# Discarded-failure backlog (R77 silent-failure controls)

Status: RATCHETED BASELINE, generated from `atlassian/forge-app/tools/audit/v3_1/allowlists/silent_failure_ast_baseline_r77.json` (do not edit the table by hand: run
`node tools/audit/v3_1/lib/silent_failure_ast_baseline.mjs --update` from `atlassian/forge-app`, then assess every new site; `tests/audit_scanner/silent_failure_ast_ratchet_r77.test.ts` fails on a new site, on growth, and on a stale document).

Total sites: 204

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
| P1 | Evidence / export / deletion / licence / security / audit path, reachable from a manifest handler, no reviewed justification: could cause false completion, lost evidence, a wrong entitlement or a security decision if a caller mishandles the typed answer | 31 |
| P2 | Same paths WITH a reviewed AUDIT-ALLOW reason or a parse/read helper, evidence-completeness gaps, scheduler and pipeline state (stale or missing scheduled evidence) | 41 |
| P3 | Stored-data read / index / resolver fallbacks, installation id, status tiles, telemetry and UI cosmetics, and code not reachable from a manifest handler | 112 |
| P4 | Test-environment import fallbacks, standalone scripts, accepted detector false positive | 20 |

## P0: fixed in this change

| Site | Consequence before | Fix and proof |
|---|---|---|
| `src/infra/kvlock.ts` acquireLock, lost-race read-back | When the conditional take-over failed and the lock record then could not be read back, the failure was swallowed (`.catch(() => undefined)`) and the caller was told HELD, i.e. "another collection or deletion is running", which was never observed. | Read-back goes through `attempt()`; an unreadable record is `UNAVAILABLE`. Test `tests/runtime/silent_failure_controls_r77.test.ts` (fails on the previous code). File added to the hard scope list. |
| `src/resolvers/ft_deleteSnapshots_v1.ts` tranche closure, progress record | The tranche resume-cursor record was deleted in a catch that ignored failure; if it survived, the tranche was still reported `TRANCHE_DELETED` although a stored record outlived the deletion. | Deleted through `attempt()`; a failure returns PARTIAL / FINALISE_FAILED and leaves the job open for the next run. Test in `tests/retention/protocol.test.ts` (fails on the previous code). |

## Fixed from P1 in the SF-P1 change (17 sites removed from the baseline)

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
| `resolvers/ft_deleteSnapshots_v1.ts` directLite, pass, verifyStage x2 | failed re-deletes (`redeleteFailed`, `lateDeleteFailed`) and failed verification-state saves (`stateSaved:false`, `stateSaveCode`) are carried in the response; receipts are unchanged (UNVERIFIED by a dedicated test: covered only by the existing deletion suites) | existing deletion suites |
| `security/resolveTenantKey.ts` resolveTenantKeyOrNull | `resolveTenantKeyOutcome` returns `{ok:false, code}` | `tests/security/silentFailureOutcomesSfR77.test.ts` |
| `shared/snapshotIntegrity.ts` computeSnapshotIntegrityHash | `computeSnapshotIntegrityOutcome` returns `{ok:false, code}` | same test |

## P1: fix next (31)

Each row: site (file, enclosing function, finding kind, shape) and consequence class.

| Site | Shape | Consequence class |
|---|---|---|
| `src/domain/enterprise/auditRetention.ts` parseRetentionStats (CATCH) `1` | EMPTY_HANDLER | EVIDENCE / INTEGRITY / EXPORT SOURCE |
| `src/domain/enterprise/campaigns/priorityIndex.ts` verifyShard (CATCH) `1` | EMPTY_RETURN | EVIDENCE / INTEGRITY / EXPORT SOURCE |
| `src/domain/enterprise/campaigns/service.ts` assignItem (PROMISE_CATCH) `1` | EMPTY_RETURN | EVIDENCE / INTEGRITY / EXPORT SOURCE |
| `src/domain/enterprise/campaigns/service.ts` createCampaignAs (PROMISE_CATCH) `1` | EMPTY_RETURN | EVIDENCE / INTEGRITY / EXPORT SOURCE |
| `src/domain/enterprise/legacyMonitoringInventory.ts` inventoryLegacyMonitoringConfig (CATCH) `1` | CONSTANT_RETURN | EVIDENCE / INTEGRITY / EXPORT SOURCE |
| `src/domain/enterprise/remediationHistory/history.ts` verifyAttributionBound (PROMISE_CATCH) `1` | EMPTY_RETURN | EVIDENCE / INTEGRITY / EXPORT SOURCE |
| `src/infra/enterprise/actors.ts` prepare (CATCH) `1` | EMPTY_HANDLER | AUDIT / IDENTITY / ERASURE |
| `src/infra/enterprise/attributionMigrationService.ts` migrateOne (PROMISE_CATCH) `1` | EMPTY_RETURN | AUDIT / IDENTITY / ERASURE |
| `src/infra/enterprise/customerVerificationPolicy.ts` changeAttributionSealingOf (CATCH) `1` | CONSTANT_RETURN | AUDIT / IDENTITY / ERASURE |
| `src/infra/enterprise/customerVerificationPolicy.ts` proposeVerificationPolicy (CATCH) `1` | NON_ACCOUNTING_STATEMENTS | AUDIT / IDENTITY / ERASURE |
| `src/infra/enterprise/customerVerificationPolicy.ts` proposeVerificationPolicy (CATCH) `2` | NON_ACCOUNTING_STATEMENTS | AUDIT / IDENTITY / ERASURE |
| `src/infra/enterprise/deletionVerification.ts` count (CATCH) `1` | CONSTANT_RETURN | EVIDENCE / EXPORT |
| `src/infra/enterprise/deletionVerification.ts` countAuthorisedRunKeys (CATCH) `1` | EMPTY_RETURN | EVIDENCE / EXPORT |
| `src/infra/enterprise/deletionVerification.ts` countSecretsPresent (CATCH) `1` | EMPTY_RETURN | EVIDENCE / EXPORT |
| `src/infra/enterprise/deletionVerification.ts` directVerifyKeys (CATCH) `1` | CONSTANT_RETURN | EVIDENCE / EXPORT |
| `src/infra/enterprise/deletionVerification.ts` enumeratePopulation (PROMISE_THEN_REJECTION) `1` | EMPTY_RETURN | EVIDENCE / EXPORT |
| `src/infra/enterprise/deps.ts` attribution (CATCH) `1` | EMPTY_RETURN | AUDIT / IDENTITY / ERASURE |
| `src/infra/enterprise/exportSource.ts` load (CATCH) `1` | EMPTY_HANDLER | EVIDENCE / EXPORT |
| `src/infra/enterprise/freeTextRedactionService.ts` resumePendingRedactions (PROMISE_CATCH) `1` | EMPTY_RETURN | AUDIT / IDENTITY / ERASURE |
| `src/infra/enterprise/identityWiring.ts` identityErasureExtras (CATCH) `1` | EMPTY_RETURN | AUDIT / IDENTITY / ERASURE |
| `src/infra/enterprise/identityWiring.ts` signer (CATCH) `1` | EMPTY_RETURN | AUDIT / IDENTITY / ERASURE |
| `src/infra/enterprise/packCoverageWiring.ts` chainSegmentReader (CATCH) `1` | EMPTY_RETURN | EVIDENCE / EXPORT |
| `src/infra/enterprise/packCoverageWiring.ts` createPackCoverageDeps (CATCH) `1` | EMPTY_RETURN | EVIDENCE / EXPORT |
| `src/infra/enterprise/packCoverageWiring.ts` createSigningKeyView (PROMISE_CATCH) `1` | EMPTY_RETURN | EVIDENCE / EXPORT |
| `src/infra/enterprise/packCoverageWiring.ts` migrationPending (CATCH) `1` | EMPTY_RETURN | EVIDENCE / EXPORT |
| `src/infra/enterprise/packCoverageWiring.ts` packHeadsReader (PROMISE_CATCH) `1` | EMPTY_RETURN | EVIDENCE / EXPORT |
| `src/infra/enterprise/packCoverageWiring.ts` packHeadsReader (PROMISE_CATCH) `2` | EMPTY_RETURN | EVIDENCE / EXPORT |
| `src/infra/enterprise/packCoverageWiring.ts` signingMaterial (CATCH) `1` | EMPTY_RETURN | EVIDENCE / EXPORT |
| `src/infra/enterprise/remediationActorErasure.ts` unattributeRecordKey (CATCH) `1` | EMPTY_RETURN | AUDIT / IDENTITY / ERASURE |
| `src/infra/enterprise/shardedEvidenceDocument.ts` evidenceDocument (CATCH) `1` | EMPTY_RETURN | EVIDENCE / EXPORT |
| `src/trust/proofBundleReader.ts` findLatestProofBundleDir (CATCH) `1` | EMPTY_RETURN | EVIDENCE / INTEGRITY / EXPORT SOURCE |

Full consequence text per site is in the baseline JSON (`consequence`). Still open inside P1: the `listOptional` / `safeSet` best-effort listing codes are P2 and not carried into receipt notes yet; `exportSource.load` (signing material failure yields an unsigned pack with no coverage section for it), `deletionVerification` (fail-safe counts), `packCoverageWiring`, `identityWiring.signer`, `customerVerificationPolicy` and the campaigns services remain to be fixed.

## P2 (41)

| Site | Shape | Note |
|---|---|---|
| `src/core/audit_snapshot/generateTrustSnapshot.ts` generateTrustSnapshot `#1` | EMPTY_HANDLER | EVIDENCE COMPLETENESS |
| `src/domain/enterprise/campaigns/priorityIndex.ts` parseManifest `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/domain/enterprise/exceptions/ledgerStore.ts` decodeCursor `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/domain/enterprise/identityErasure.ts` parseErasureState `#1` | EMPTY_RETURN | reviewed AUDIT-ALLOW reason present in source |
| `src/domain/enterprise/remediationDiscovery/service.ts` decodeListCursor `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/domain/enterprise/remediationHistory/history.ts` parseHead `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/domain/enterprise/reporting/dashboardService.ts` safe `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/domain/enterprise/reporting/scopedExtractSigning.ts` parse `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/domain/enterprise/shardedEvidence.ts` parseEnvelope `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/infra/enterprise/accessIntelService.ts` accountCountsOf `#1` | EMPTY_RETURN | reviewed AUDIT-ALLOW reason present in source |
| `src/infra/enterprise/accessIntelService.ts` read `#1` | EMPTY_RETURN | reviewed AUDIT-ALLOW reason present in source |
| `src/infra/enterprise/actors.ts` stable `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/infra/enterprise/attributionStore.ts` get `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/infra/enterprise/auditStore.ts` parsePending `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/infra/enterprise/auditStore.ts` readEntry `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/infra/enterprise/changesService.ts` readDesc `#1` | EMPTY_RETURN | reviewed AUDIT-ALLOW reason present in source |
| `src/infra/enterprise/decisionLinkMigrationService.ts` peekKey `#1` | EMPTY_RETURN | reviewed AUDIT-ALLOW reason present in source |
| `src/infra/enterprise/extendedDatasetCollector.ts` body `#1` | EMPTY_RETURN | reviewed AUDIT-ALLOW reason present in source |
| `src/infra/enterprise/freeTextDiscovery.ts` parse `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/infra/enterprise/identityConsentStore.ts` readConsentSafe `#1` | EMPTY_RETURN | reviewed AUDIT-ALLOW reason present in source |
| `src/infra/enterprise/inventoryService.ts` read `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/infra/enterprise/licenseApiAdapter.ts` safeGet `#1` | EMPTY_RETURN | reviewed AUDIT-ALLOW reason present in source |
| `src/infra/enterprise/licenseApiAdapter.ts` safeSet `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/infra/enterprise/policyUpgradeService.ts` readDecision `#1` | EMPTY_RETURN | reviewed AUDIT-ALLOW reason present in source |
| `src/infra/enterprise/provisionedSigningSeed.ts` provisionedFingerprint `#1` | EMPTY_RETURN | reviewed AUDIT-ALLOW reason present in source |
| `src/infra/enterprise/remediationActorErasure.ts` safeParse `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/infra/enterprise/remediationHistoryReader.ts` readLedger `#1` | EMPTY_RETURN | parse / read helper: a malformed or unreadable stored value is treated as absent |
| `src/infra/storageWriteGuard.ts` wrapMethod `#1` | EMPTY_HANDLER | reviewed AUDIT-ALLOW reason present in source |
| `src/jobs/v565/snapshotMasterEnqueueAdapter.ts` enqueueSnapshotMaster `#1` | EMPTY_HANDLER | SCHEDULING / PIPELINE STATE |
| `src/phase4/timeline.ts` detectChanges `#1` | EMPTY_RETURN | STORED-DATA READ / INDEX |
| `src/phase4/timeline.ts` updateMetricsSnapshot `#1` | LOG_ONLY | STORED-DATA READ / INDEX |
| `src/phase4/timeline.ts` updateSchedulerState `#1` | LOG_ONLY | STORED-DATA READ / INDEX |
| `src/phase6/distributed_lock.ts` release `#1` | LOG_ONLY | STORED-DATA READ / INDEX |
| `src/phase6/snapshot_storage.ts` listRuns `#1` | LOG_ONLY | STORED-DATA READ / INDEX |
| `src/phase6/snapshot_storage.ts` listSnapshots `#1` | LOG_ONLY | STORED-DATA READ / INDEX |
| `src/phase6/snapshot_storage.ts` storageListByPrefix `#1` | EMPTY_RETURN | STORED-DATA READ / INDEX |
| `src/resolvers/ft_deleteSnapshots_v1.ts` listOptional `#1` | EMPTY_HANDLER | reviewed AUDIT-ALLOW reason present in source |
| `src/resolvers/ft_deleteSnapshots_v1.ts` runBatchCore `#1` | EMPTY_HANDLER | reviewed AUDIT-ALLOW reason present in source |
| `src/resolvers/ft_runAccessIntelligence_v1.ts` handler `#1` | EMPTY_HANDLER | reviewed AUDIT-ALLOW reason present in source |
| `src/status/collectSnapshotCore.ts` collectSnapshotCore `#1` | EMPTY_HANDLER | COLLECTION STATUS |
| `src/status/collectSnapshotCore.ts` collectSnapshotCore `#2` | LOG_ONLY | COLLECTION STATUS |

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
