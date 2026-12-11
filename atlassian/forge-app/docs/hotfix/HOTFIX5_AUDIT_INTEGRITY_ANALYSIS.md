# Hotfix5 audit-integrity analysis: F100 phase 10 finding on ft_deleteSnapshots_v1.ts:325

## What CI reported
Core run 48800548572 (candidate 485593bf), step "Run enterprise audit v3.1 (F100 offline - 5x stability)", phase [10] (tools/audit/v3_1/lib/silent_failures.sh): `catch_silent_failure | src/resolvers/ft_deleteSnapshots_v1.ts:325`.

## Verdict
1. **The reported line was a false positive of the text heuristic.** Phase 10 finds the token `catch\s*\(` with ripgrep, then takes the 25 lines starting at that line (not the catch block) and flags the finding when that window contains `console.` or `return null|undefined|[]|{}` and no allow pattern. Line 325 was a COMMENT ("... inside try/catch (the platform may refuse it) ..."). The text `catch (` in the comment matched; the following 25 lines contain `console.log` and `return {...}` text. No catch clause starts on that line.
2. **The real code on the next line was invisible to the scan: a detector blind spot.** `catch { failed++; }` uses an optional catch binding, which the pattern `catch\s*\(` never matches. The same blind spot applies to every promise rejection handler (`.then(ok, fn)`, and `.catch(fn)` unless a log call or an empty return happens to sit in the 25-line window). The text scan therefore could neither have confirmed nor refuted a swallowed failure in this code.
3. **No functional defect was found in the deletion chain.** The tracing below, and the tests in `tests/hotfix_r77/failure_chain_r77.test.ts`, show that the failure was counted (`failed++`), that an independent read-back verification catches a key that survived, and that the final status cannot be DELETED/PROVEN while a key stands.
4. Commit 4c537e71 (rewrite to `.then(() => true, () => false)` so that the text scan stops matching) is NOT adopted: it changed syntax to avoid a heuristic and added no accounting. This candidate instead replaces ad hoc catch blocks in the chain with a structured outcome (`src/shared/outcome.ts`) and closes the detector gap.

## Failure trace (every storage failure in delete-all)
| Failure | Classification | Retry | Continuation | Final result | Evidence / UI |
|---|---|---|---|---|---|
| refused delete of a historical slash key | `attempt('DELETE_HISTORICAL')` -> `{ok:false, code:'DELETE_HISTORICAL:<ErrorClass>'}`; `failed++`; code recorded in the ledger | the key stays in `todo`; the cursor is rolled back (`next - todo.length`) so it is re-read next call; a read-back (`presentWithHash(todo)`) independently adds survivors to `failed` | job record stays; `CONTINUE` re-runs the slice | `PARTIAL` / `DELETE_INCOMPLETE`, `ok:false`, `failureCodes`, no `completeness` | log `[FT_DELETE_SNAPSHOTS] phase PARTIAL` with `failureCodes`; UI shows the reason and "Resume deletion" |
| `batchDelete` returns `failedKeys` | `BATCH_DELETE:FAILED_KEYS` | same | same | same | same |
| `batchDelete` rejects (network, quota) | `BATCH_DELETE:<ErrorClass>`; the whole page counted failed | same | same | same | the error message is never returned or logged, only the class |
| pointer / chain head delete fails | `DELETE_POINTER:<ErrorClass>` | pointers are retried first on every run | same | PARTIAL | same |
| legacy hash-chain delete fails | `DELETE_LEGACY_CHAIN:<ErrorClass>` | retried by the next final sweep | same | PARTIAL | same |
| progress cursor set/delete fails | counted as housekeeping (`housekeepingFailures`); a cursor is an optimisation, never evidence of deletion | the cursor loss only repeats reads | n/a | cannot produce DELETED by itself: DELETED still needs the strict whole-list read-back | n/a |
| job record cannot be deleted at the end | `FINALISE_FAILED` | next CONTINUE closes it | job stays open | PARTIAL / `FINALISE_FAILED` | UI shows the reason and Resume |
| read refused (strict read of a historical key) | read helper returns "unreadable", never "absent" | n/a | n/a | the probe becomes UNVERIFIABLE: at most `DELETED_IDENTIFIED` / `LEGACY_SLASH_KEYS_NOT_VERIFIABLE`, never PROVEN | UI words it as "cannot be proven" |
The test `EXHAUSTIVE single-failure sweep` makes each stored key (all legacy families, governed keys, pointers, historical slash keys) refuse deletion in turn and asserts that the final status is never DELETED/PROVEN while that key stands. Mutation check: removing both the count and the read-back makes the suite fail.

## Detector correction (additive, narrow)
- `lib/silent_failures.sh` is unchanged in behaviour (a fixture proves it still flags a `catch (e) { console.log(e); return null; }`).
- New `lib/silent_failure_ast.mjs` (TypeScript AST) flags a DISCARDED failure: empty / comment-only / log-only catch (with or without a binding), `return`/`return undefined|null|[]|{}` as the only exit of a catch, and promise handlers `.catch(fn)` / `.then(ok, fn)` whose function is empty, log-only or yields an empty value. Accepted: rethrow, counted or recorded failure, a result object, a boolean the caller checks, a checked structured outcome, a named handler. Comments never count as accounting.
- Scope: `allowlists/silent_failure_ast_scope.txt` lists the deletion and collection chain (a SCOPE list: listed files must be clean; there is no exception list). It is wired into phase 10 as an extra pattern. Nothing was removed from the existing scan.
- Fixture suite: `tests/audit/silent_failures_fixtures_r77.test.ts` runs the real phase-10 script against fixture repositories: 15 unsafe forms must FAIL, 8 accepted forms must PASS, the text heuristic is unchanged, and its two limitations (matching comment text; blind to optional-binding catch and promise handlers) are characterised.

## Known remaining defects of the same class (not in scope, not fixed)
A repository-wide AST run over the files that import the key-value store finds 39 discarded-failure sites outside the chain above (for example `enterprise/installation.ts`, `enterprise/storageMetrics.ts`, `phase4/timeline.ts`, `phase6/snapshot_storage.ts`, `gadget-resolver.ts` x7). They are pre-existing, mostly read-side or cosmetic, and fixing them is a broader change than this hotfix; extending the scope file is the way to bring them under the gate one at a time.
