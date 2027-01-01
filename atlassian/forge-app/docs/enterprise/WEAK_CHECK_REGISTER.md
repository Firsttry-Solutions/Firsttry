# Weak checks and unexecuted test files (register; evidence is LOCAL against the 89d1026a build tree unless stated)

Nothing here deletes or weakens a test. `tests/ci/weak_check_ratchet.test.ts` pins today's counts so they can only go down, and lists every test file the default suite never runs so a new one cannot appear silently. A skipped, vacuous or unexecuted test is not evidence for any requirement.

## 1. Never-failing patterns in tests/ (counted by the ratchet; main tree)
| Pattern | Count | What it is |
|---|---|---|
| `expect(true).toBe(true)` | 109 (51 files) | Three kinds seen in a sample: (a) 17 "[FT_TEST_PASS_…] — marker" tests that only print a marker (vacuous by design; the real checks are the other tests in the same file); (b) a trailing no-op after a real guard that already throws or calls `expect.fail` when a violation is found (e.g. `admin/phase5_admin_static_enforcement.ts`): the check is real, the last line is redundant; (c) pure no-ops marked informational or "would be checked via HTML" (`seed_first_snapshot.test.ts:254`, `admin/phase5_admin_page.test.ts:200`): these protect nothing. Per-occurrence classification of the other ~85 is NOT done. |
| tests with no assertion at all (heuristic) | 71 | Not individually reviewed. |
| `it/test/describe.skip|todo` | unconditional: at most 6 (0 today); conditional: 6 files, 7 markers, each named in the ratchet with the condition under which it runs | Conditional skips are the scale and capacity cases that run only when their switch is set (the complete run sets it); the pin lists each file and its condition. |
Requirement mapping per item is NOT established (the requirement register is not in this repository).

## 2. Test files the default suite never runs (vitest include is `tests/**/*.ts`)
Run once on the 89d1026a tree with an ad-hoc config (not committed): 16 files under `src/` outside the gadget UI.
- Cannot load (7): `validators.test.ts`, `security/canonicalJson.selftest.ts` (no vitest suites), `__tests__/DashboardSnapshotV1.test.ts` (imports `../src/shared/DashboardSnapshotV1`, path no longer exists), `phase4/timeline.test.ts` (imports `/src/src/phase4/timeline`), `phase4/phase4_evidence_backfill.test.ts`, `phase9/determinism.test.ts`, `phase9/truth_enforcement.test.ts` (import `@jest/globals`, not installed: Jest-era files).
- Load, 12 tests fail in 7 files: `phase9_5b/blind_spot_map` (1), `phase9_5a/counterfactual_ledger` (2), `phase8/metrics_compute` (2), `__tests__/ft_getDashboardState_v1.envelope` (3), `__tests__/DashboardSnapshotV1BuildIdentityFallback` (1), `__tests__/RuntimeProofpackV2_NoSimulation` (1), `__tests__/ReviewerGate_NoFreezeOverride` (2).
- Load and pass (2): `gadget-resolver.test.ts`, `continuous-drift/__tests__/phase2.unit.test.ts`.
These are legacy tests that drifted from the code; a failure is not proof of a product defect and a pass here is not evidence either until each is adopted into `tests/` or explicitly retired by an owner decision. `src/phase9_5b/blind_spot_map.ts` is imported by no runtime code (only its own test), so its failing hash test (`verifyBlindSpotHash` still true after `coverage_percentage = 0`; with an empty snapshot list the value may already be 0, so this may be a test defect) is NOT a customer-reachable defect. UNVERIFIED either way.
The unexecuted test files under `src/` (gadget-ui included) are registered one by one in `tests/ci/uncollected_src_tests.json` (reason, result of the last run, sha256 of the reviewed file); three passing files were moved to `tests/legacy_src/` and the seven milestone-1 scripts are run by `tests/legacy_src/milestone1_scripts.test.ts`. None of the registered results is coverage.

Other unexecuted-by-vitest files (shell selftests under `scripts/proof` and `tools`, `e2e/*.spec.ts`, gadget-UI tests) are run by other scripts or are manual; not classified here.

## Batch B update (quarantined legacy tests repaired, retired or registered)

- The 19 quarantined `src/` test files were repaired and moved to `tests/legacy_src/` (one covering test each, with behaviour and runtime reachability in `tests/ci/uncollected_src_tests.json` under `moved`); the originals are gone from `src/`. `files` in that register is now empty on purpose: a new unexecuted test file under `src/` is still red until registered.
- Outdated expectations fixed, with the reason in each file: counterfactual ledger (earliest evidence date is the first snapshot, normalised to milliseconds; "immutable historical records" is lower case), blind-spot map (the corruption step set coverage to the value it already had, so the check could not fail), timeline (tests mocked the wrong module; now an in-memory `@forge/kvs`; twelve constant assertions removed), validators (own runner never called by vitest), envelope (four constant assertions removed).
- Retired: `ui_build_meta.test.ts` (tested a generated, git-ignored file), recorded under `retired` with its replacement. The legacy copy of `phase9_5b/blind_spot_map` was retired (its 16 tests are the ones in `tests/phase9_5b/blind_spot_map.test.ts`); the module is imported by no runtime code: not reached at runtime.
- One production change: `canonicalMetricsRunJson` (src/phase8/metrics_model.ts) sorted the caller's arrays in place; it now sorts copies. Two new tests fail on the old file.
- Vacuous passing tests (27: gadget_resolver 6, continuous_drift_phase2 18, three milestone-1 scripts) are listed in `tests/ci/vacuous_tests.json` and are not evidence; `tests/ci/vacuous_tests.test.ts` fails if one starts importing product code without leaving the list.
- Audit phase 06 (double run) now runs the collected `tests/legacy_src/milestone1_export_full_pack.test.ts` (1 test, about 16 s) and requires more than 0 tests and success in both runs; the earlier `.mjs` candidate gave 0 tests and still printed PASS. The procurement packet names `tests/legacy_src/phase9__determinism.test.ts`.
