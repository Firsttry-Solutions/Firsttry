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
Other unexecuted-by-vitest files (shell selftests under `scripts/proof` and `tools`, `e2e/*.spec.ts`, gadget-UI tests) are run by other scripts or are manual; not classified here.
