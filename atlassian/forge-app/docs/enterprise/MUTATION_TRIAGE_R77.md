# Mutation triage R77

Runner: `tools/mutation/run_auto_mutations.mjs` (operator mutants, at most 30 per file, evenly sampled; focus tests = tests naming the module). Per-mutant results are appended with fsync to `firsttry-private/r77/mutation/mutants.jsonl` (before: new tests excluded with `--exclude mutationR77`) and `mutants_after*.jsonl` (survivors re-run with the killing tests). Resumable by (file, line, operator); per-mutant timeout 300 s (timeout counts as killed); `--maxWorkers=2`.
Sampling is a sample, not exhaustive: a high kill rate on 30 mutants is not proof for the other sites.

| File | Before K/S/I | After K/S/I | Remaining survivors |
|---|---|---|---|
| assurance/authorize.ts | 23/3/4 | 26/0/4 | 0 (3 killed by the predecessor tests mutationR77/authorize*) |
| licenceEvidence.ts | 14/2/5 | 16/0/5 | 0 |
| licenceFreshness.ts | 23/3/4 | 26/0/4 | 0 |
| queuedAuthorisation.ts | 28/0/2 | 28/0/2 | 0 |
| auditStore.ts | 11/12/7 | 20/3/7 | 3 equivalent |
| auditCallSite.ts | 10/10/8 | 20/0/8 | 0 |
| packCoverage.ts | 17/7/4 | 20/4/4 | 4 equivalent |
| signingPurpose.ts | 21/8/1 | 25/4/1 | 4 equivalent |
| keyHistory.ts | 19/10/1 | 29/1/1 | 1 equivalent (type) |
| identityConsent.ts | 20/9/1 | 27/2/1 | 2 equivalent (type) |
| attributionBinding.ts | 22/7/1 | 28/1/1 | 1 equivalent |
| auditorGuard.ts | 15/8/7 | 20/3/7 | 3 equivalent |
| exportScope.ts | 14/12/4 | 26/0/4 | 0 |

INVALID mutants (all files): the mutation replaces `<` / `>` inside a TypeScript generic or type signature (for example `Promise<=X>`); the module no longer compiles, no test runs. They are not survivors and say nothing about test strength. EQUIVALENT by construction.

## Surviving mutants: all EQUIVALENT
- Type-only lines (the mutated `true`/`false` is inside a TypeScript type, erased at compile time): auditStore:45; signingPurpose:30,31; keyHistory:21; identityConsent:54 (x2); auditorGuard:32.
- Dead or overwritten variable: auditStore:93 (`let unattributed = false; void unattributed`); signingPurpose:55 (`good` is assigned in both try and catch before use).
- Unreachable defensive branch: signingPurpose:56 (`catch { good = false }`: Ed25519 import of any 32 bytes and verify of a 64-byte signature do not throw once the hex shapes are validated); auditStore:187 (`catch { return null }` in headAsOf: readHead/readEntry handle storage faults themselves); packCoverage:66 (`countOf` is only called for a non-null, non-undefined section).
- Sort comparator `<` to `<=` (packCoverage:79, 84, 88): differs only for equal keys; dataset kinds, file paths and ledger names are unique by construction.
- attributionBinding:91: the value `l` is unused when `stored` is null or undefined, and `validateStoredLink(null/undefined)` is pure and returns null.
- auditorGuard:55 (`roleDelegationEnabled`): the policy is not consulted when the context is only used to derive account and installation.
- auditorGuard:60 (`&&` to `||`): reaching the line with a null context is impossible, because a null context has no account id and was refused earlier.

## TEST_GAPs closed (killing tests in `tests/domain/enterprise/mutationR77/`, each proven by re-running the mutant)
- authorizeLicenceGraceR77, authorizeInputsR77, licenceEvidenceInputsR77, licenceFreshnessNormaliseR77, licenceWorkDecisionExportR77 (predecessor tests).
- attributionBindingGuardsR77: each guard alone; exportScopeBoundariesR77: scope boundaries, grant revocation and change.
- auditStoreSurvivorsR77: pseudonym recorded on pending intents, per-ref attribution counts, population completeness, INTENT_CONFLICT, pending count exclusions, headAsOf with bad instant, reconcile grace boundary.
- auditCallSiteSurvivorsR77: excerpt cap (500 exactly), truncation, unverified chain, unavailable pages, default coverage, best-effort outcomes.
- signingPurposeSurvivorsR77: each malformed field alone, fingerprint mismatch, empty trusted list.
- keyHistorySurvivorsR77, identityConsentSurvivorsR77, packCoverageSurvivorsR77, auditorGuardSurvivorsR77 (denials before any ledger read, retryability, event identity per pseudonym).

## Limits
- auditorGuard has no test naming it: the runner uses `--tests` with the four acceptance suites that reach it through the registry.
- The original 4-file survivor details were lost with DEV2's run; they were re-measured here (same operators and sites).
- Unbounded sites per file were not run (max 30 per file).
