# Live replay-protection probe plan (NOT executed; needs owner approval of this exact plan)

Purpose: prove, on the real repository and the real GitHub plan, the properties the claim design relies on. Synthetic approval ids only. No Forge secrets, no environments, no deployment, no real approval id.

## Refs (probe namespace only, never the production namespace)
- claim refs:   refs/tags/ft-probe-claim/<sha256(synthetic id)>   (points at an existing harmless commit: the current main tip)
- receipt refs: refs/tags/ft-probe-receipt/<sha256(synthetic id)>
- synthetic ids: probe-<run_id>-A1 ... (16+ chars, prefix "probe-"; the production workflow refuses ids starting with "probe-")

## Ruleset configuration (RULESET_PROPOSAL.json)
1. Create tag ruleset `ft-guarded-probe` (restrict deletions, restrict updates, block force pushes; no bypass actors) on the two probe patterns ONLY. Owner creates it (this session cannot write rulesets). Existing ruleset `Sec` and all branch protections are unchanged; the probe snapshots `GET /rulesets` before and after and fails if anything else changed.
2. The production ruleset `ft-guarded-claims` is created only after the probes pass, with the same rules on `ft-claim/*` and `ft-receipt/*`.

## Probe workflow (to be drafted only after this plan is approved)
- trigger: `workflow_dispatch` on the locked ref `forge-probe/run` only, with inputs `probe_id` and `phase` (the former push-of-request-file transport is removed); no push/schedule.
- permissions: `contents: write` ONLY. No `actions`, `id-token`, `packages`, `pull-requests`. No `environment:`, so no secrets can exist in it. No third-party actions. Code identical to main (same check as production).
- the claim helper is the production helper (`guarded_lib.mjs`) with the namespace prefix as a parameter; nothing else differs.

## Probes and expected results
| # | Probe | Pass criterion |
|---|-------|----------------|
| P1 | 10 parallel jobs claim the same synthetic id | exactly one 201; nine read back the ref (200) and report ALREADY_CLAIMED |
| P2 | same job claims again | ALREADY_CLAIMED, 1 attempt |
| P3 | a SECOND workflow run (new push, new runner) claims the same id | ALREADY_CLAIMED (persistence across runner executions) |
| P4 | PATCH (update, then force update) of the claim ref with GITHUB_TOKEN | refused (403/422) and ref sha unchanged |
| P5 | DELETE of the claim ref with GITHUB_TOKEN | refused and ref still readable |
| P6 | interrupted run: claim, then the job is cancelled before the receipt step | claim ref exists, no receipt; a re-run of the same id is refused (ALREADY_CLAIMED); nothing retried |
| P7 | create a receipt twice | second refused |
| P8 | 422 handling: claim with an invalid sha | classified CLAIM_UNCERTAIN_422_NOT_CONFIRMED_DUPLICATE, not a duplicate |
| P9 | owner-side admin probe (owner action, GitHub UI or `gh api -X DELETE` as admin on one probe ref) | recorded: whether the ruleset blocks a repository admin; this determines the residual-risk statement |
| P10 | protection snapshot diff before/after | identical apart from the new probe ruleset |

## Cleanup / retention
- Probe refs are tiny (about 20 refs) and are blocked from deletion by the probe ruleset by design. Recommended: RETAIN them as evidence until the production ruleset is verified; afterwards the owner disables the probe ruleset and deletes the probe refs in one step (a single `gh api` loop which I will supply), then deletes the probe ruleset. Alternative: leave them permanently.
- Nothing in the probe touches `ft-claim/*`, `ft-receipt/*`, the validation branch, secrets or environments.

## Phases (dispatch inputs: exactly `probe_id` and `phase`)
- `initial`: P1 ten concurrent runners claim one NEW id: exactly 1 winner + 9 confirmed duplicates; then update/force-update/deletion denial, invalid reference, receipt replay, interruption, rerun-refusal evidence.
- `persistence` (a later push with the SAME `probe_id`): the same ten-runner claim must give 0 winners + 10 confirmed duplicates, plus a separate-runner `persist` check. A never-used id cannot pass this phase.
- The request is committed by the owner to the protected `forge-probe/run` branch; Claude only prepares its content.
