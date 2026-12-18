# Skipped tests (R76f QA)

Source: full vitest run (JSON reporter) of integration/r72-successor 5059de74 on 2026-12-08: 7522 tests, 20 reported skipped, in 7 files. Every one was a deliberate gate; none hides a failure.
Nothing among the 20 needs the network or a hosted resource. Claim level for the unskipped tests: LOCALLY_REACHABLE (local harness, passing). Nothing here is CI_PROVEN until the exact-SHA run.

| File | Skipped tests | Mechanism and reason | Acceptance gap? | R76f disposition |
|------|---------------|----------------------|-----------------|------------------|
| tests/backbone_fix_a_correlation_echoing.test.ts | 6 (3 probe, 1 handler, 2 invariant/probe-nonce cases) | `describe.skip`, "DISABLED FOR L0, old envelope format" | No: they pass on the current code | UNSKIPPED, 6 pass |
| same | 4 (`ft_getDashboardState_v1` cases asserting `response.meta.ui_req_id`) | same | POSSIBLE GAP, owner decision. Called without an installation context, the resolver returns the fail-closed HARD_ERROR envelope (`TENANT_CONTEXT_MISSING`) that has no `meta`, so `meta.ui_req_id` is undefined (reproduced). Either the error envelope should echo `ui_req_id` (a correlation gap) or the tests need an installation-context fixture | Kept `it.skip`, reason written in the file; not weakened, not deleted |
| tests/runtime/acceptance/04_capacity.test.ts | 4 (large and xl, two tests each) | `FT_SCALE_FULL=1` gate | No, size classes absent from the default run | UNSKIPPED: 0.8 to 4.4 s per case locally |
| tests/runtime/acceptance/19_full_admin_scale.test.ts | 2 (large, xl) | same gate | No (cost only) | large UNSKIPPED (9.5 s, own 900 s budget). xl STILL SKIPPED (82 s locally); passes with `FT_SCALE_FULL=1` (verified) |
| tests/runtime/acceptance/32_operating_cost_pump.test.ts | 1 (large) | same gate | No | UNSKIPPED: 0.9 s |
| tests/runtime/acceptance/33_operating_cost_ledger.test.ts | 2 (findings19998, findings20001Degraded) | same gate (`c.big`) | No (cost only) | STILL SKIPPED: 10 to 11 s each, at the 10 s default budget. Pass with `FT_SCALE_FULL=1` (verified) |
| tests/runtime/acceptance/34_operating_cost_workflows.test.ts | 1 (large) | same gate | No | UNSKIPPED: 0.6 s |

Totals: 10 + 4 + 2 + 1 + 2 + 1 = 20. After R76f: 13 unskipped and passing, 7 still skipped (4 backbone envelope cases, 19 xl, 33 x2).

## Silent vacuous passes (not reported as skipped)
Two tests return early, and so report PASSED, when the UI bundle is absent: tests/migration/no_fixture_in_release.test.ts ("the built UI bundle, when present...") and tests/ui_fatal_customer_safety_contract.test.ts ("dist bundle must not contain..."). In this checkout `src/gadget-ui/dist` holds only asset-index.css, ft_styles.css and index.html (no app bundle), so both assert over no JavaScript. They are environment-dependent coverage, not unimplemented behaviour; they gain value only after `build:gadget`. Left unchanged (a change would alter a gate the orchestrator owns).

## Timeouts that looked like failures (fixed)
Two tests failed in the full run only by the 10 s default timeout, not by assertion: priorityBackfillR76c property test (6.3 to 7.2 s alone, 10.3 s loaded) and tests/ci/runtime_url_allowlist.test.ts "passes on the real tree" (4.8 to 5.2 s alone, 13.3 s loaded). Both now carry an explicit budget with the measurements in a comment.

## R76g HARDEN disposition (2026-12-08, branch feature/harden-r76g)
Expected-fail (`it.fails` / `test.fails`): NONE remain in tests/ or src/. A grep for `.fails(` finds no call; the three files that mention "it.fails" in a comment (tests/runtime/governanceDeletionR74.test.ts, tests/runtime/acceptance/03_evaluation_export_verify.test.ts, tests/domain/enterprise/licenceFixtures.test.ts) describe defects that were fixed and whose tests are now normal `it` (the stale comment in licenceFixtures was corrected).
Skipped (`it.skip`), unchanged from the R76f table above: 7 remain, each with its reason.

| Test | Count | Why still skipped | Disposition |
|------|-------|-------------------|-------------|
| tests/backbone_fix_a_correlation_echoing.test.ts, `ft_getDashboardState_v1` cases | 4 | The resolver called without an installation context fails closed (HARD_ERROR, TENANT_CONTEXT_MISSING) with no `meta`; asserting `meta.ui_req_id` needs an owner decision (echo ui_req_id in the HARD_ERROR envelope, or rewrite against an installation-context fixture) | OWNER DECISION pending; not deleted, not weakened |
| tests/runtime/acceptance/19_full_admin_scale.test.ts, xl | 1 | cost gate FT_SCALE_FULL=1 (82 s) | passes with the gate (verified by QA); run in the scale job, not the default run |
| tests/runtime/acceptance/33_operating_cost_ledger.test.ts, findings19998 and findings20001Degraded | 2 | same gate (10 to 11 s each, at the default budget) | passes with FT_SCALE_FULL=1 (verified by QA) |

Silent vacuous passes (bundle absent): unchanged; the cold-clone `build:gadget` run (docs: HARDEN report) builds the bundle, after which those two tests assert for real.
