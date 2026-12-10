# B1 reconciliation: committed sharded evidence in the governed lifecycle (R68, from code and runtime, not from documents)

Question: earlier records say campaigns, decisions, verification and export use committed sharded evidence through the shared materialiser; the 139-row matrix said G07 and G08 use the legacy snapshot. Answer per path, read from source and proven by a test that does not seed a legacy snapshot.

| Path | Source truth | Runtime proof | Verdict |
|---|---|---|---|
| Campaign creation | `createCompositeEvidenceReader` in `src/infra/enterprise/campaignEvidence.ts` reads legacy snapshots and committed sharded runs (through `materializeShardedSnapshot`); used by `src/resolvers/enterprise/modules/campaigns.ts` | `tests/runtime/acceptance/08_sharded_lifecycle.test.ts` (no `ft:snapshot:` key exists) | Stale document (E07 row and G08 said legacy only) |
| Decision, approval, exception | The decision binds the evidence content hash of the campaign item; approval and exception read the decision record, not evidence | `08` and `tests/runtime/acceptance/22_sharded_regression.test.ts` | Stale document |
| Remediation verification | `loadSnapshot` in `src/infra/enterprise/decisionPorts.ts` accepts a legacy key or a committed sharded run id | `08` (verified), `22` A (verified), D (lost visibility), E (corrupted chunk), F (other installation), G (stale), B (incomplete coverage) | Insufficient test, now covered; code was correct |
| Regression, administrator submits a candidate | Same port | `22` A (REGRESSED or STILL_PRESENT, never resolved) | Insufficient test, now covered |
| Regression, scheduled re-evaluation after a collection (pump step D) | `latestCommittedRun` in `src/infra/enterprise/pumpMaintenance.ts` listed only legacy publication jobs and passed a bare numeric id, which `reevaluateAfterCollection` rejects (it required a `ft:snapshot:governance:<ms>` key). Neither a sharded nor a legacy run ever reached re-evaluation through the pump | `22` C failed before the change (verification stayed VERIFIED after a later run showed the finding) and passes after | REAL incomplete execution path, fixed by reusing the sharded reader (`newestCommittedRuns`); the legacy id is now built as a full snapshot key (read from code, no test exercises that legacy branch) |
| Export | `src/infra/enterprise/exportSource.ts` serves committed run ids; a legacy key is refused on purpose (the shipped format 4 export serves those) | `08` (export, offline verify, one changed byte fails), `03_evaluation_export_verify.test.ts` | Working as designed |
| Scheduled evaluation | `src/infra/enterprise/collectionEvaluation.ts` evaluates committed runs through the run descriptor | `03_evaluation_export_verify.test.ts` | Working |

No working code was rewritten. The only code change is the pump re-evaluation source and the run-id validation in `src/infra/enterprise/decisionMaintenance.ts`.

## Lifecycle proofs on sharded runs (`22_sharded_regression.test.ts`)
Recurrence and regression (A, C); verified resolution only when the fixed run has complete coverage (A) and never on partial coverage (B); lost visibility is not resolution (D); non-comparable runs give no invented difference (H, and B through the drift monitor); stale evidence refused (G); corrupted evidence refused (E); another installation's run refused (F). Verdict strings are matched as "not VERIFIED" plus the expected reason family, and the item risk status is asserted not RESOLVED_VERIFIED in every negative case.

## States kept distinct (no PASS or FAIL collapse)
The domain states stay separate end to end: MET, NOT MET, PARTIAL, NOT READY, NOT ASSESSED, NOT APPLICABLE, UNKNOWN (governance panel wording, one word per backend state), RISK_REMAINS, RESOLVED_VERIFIED, NOT_VISIBLE, VERIFICATION_FAILED, COVERAGE_INCOMPLETE, REGRESSED, NOT_COMPARABLE, NOT_AVAILABLE (review displays). The gadget only words a state the server sent; it holds no decision logic (`tests/domain/enterprise/collection/plainLanguage.test.ts`).

## Second defect found while proving the lifecycle
`ft_getDriftMonitor_v1` turned an unreadable earlier run (chunks expired or damaged) into a generic service error (`EVALUATION_CHUNK_MISSING`). It now answers NOT_AVAILABLE with reason RUN_NOT_READABLE and compares nothing (`22_sharded_regression.test.ts`, case I).

## Third defect found while proving the legacy path
`createOutcomeEvidencePort` read a legacy snapshot from storage and trusted the hash it recorded without recomputing it, so a stored snapshot whose content had been changed could have verified a remediation. It now recomputes the canonical hash and treats a mismatch as inaccessible evidence (verification NOT_VERIFIABLE, EVIDENCE_INACCESSIBLE). Test fixtures now carry real hashes. Legacy-path cases in `tests/runtime/decisionsLifecycle.test.ts`: missing, legacy, partial, truncated, stale, unchanged copy, corrupted, lost visibility (PROJECT_NOT_VISIBLE) and a dataset that is not complete; every case asserts the item is not RESOLVED_VERIFIED. Recurrence: a VERIFIED item whose finding returns in a later committed run is REGRESSED and its remediation is reopened, once per run (same file, regression case).
