# SYNTH-OPS: synthetic evaluation dataset and scripted evaluation run (R77)

Test support only. Nothing here ships: no file under `src/` refers to it, there is no network call, no customer data and no real clock.

- Generator: `tests/support/demo/synthOps.mts` (seed `ft-synth-ops-v1`, built on the existing seeded tenant generator and PRNG streams). Two captures of one synthetic site, T0 and T0 + 7 days.
- Specification values (the 30-minute evaluation pack, section 4) are TARGETS in `SYNTH_OPS_TARGETS`. Every number a person sees comes from `readBack()`, which re-derives the counts from the generated data. `tests/demo/synthOps.r77.test.ts` asserts read-back equals target.
- Scripted run: `tests/support/demo/evaluationRun.mts`, executed by `tests/demo/evaluationRun.r77.test.ts` through the real registered resolvers. Part A is the shipped read-side flow (collect, findings, export, offline verification, one-byte negative control). Part B is the candidate journeys (inventory drift between the captures, access drift, health queue, governed clean-up propose / approve by a second administrator / dry run / confirmed run / independent verification).
- The transcript is deterministic (two runs are byte-identical) and pinned in `tests/demo/evaluationRun.transcript.txt`. Print or regenerate it with `DEMO_TRANSCRIPT_OUT=<file> npx vitest run tests/demo/evaluationRun.r77.test.ts`.
- Limits stated in the transcript: remediation of an `anyone` grant is review only (no permission-scheme write path is shipped); restore preview is not driven (default OFF, trust source is an owner decision). The widening between captures is represented as one project moving onto the scheme that carries the `anyone` grant.
