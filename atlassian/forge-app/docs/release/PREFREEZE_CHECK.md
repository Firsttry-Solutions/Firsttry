# Pre-freeze check (R77)

Run before any expensive acceptance, staging or hosted run (about 2 min, offline, no network, needs `jq`, `rg`, node 22, the repo `node_modules`):

    cd atlassian/forge-app && node tools/release/prefreeze_check.mjs        # --only c1,c4  --json  --superseded <sha8,sha8>

Exit 0 only if every check passes; a check that cannot run is a FAIL.

| Check | What it catches |
|---|---|
| c1_generated_docs | `regenerate_trust_facts.sh` then `git status docs/trust` must be empty (the Candidate 6 failure); `gen_traceability_matrix.mjs --check` |
| c2_manifest | offline `@forge/manifest` validation of `manifest.yml` and `manifest.nonprod-licence.yml`; function keys <= 23 chars; licence manifest equals the derivation of the free one; manifest fingerprint and scope allowlist/rationale tests |
| c3_build_artifacts | `gen_build_artifacts.mjs` runs; `licenceBuild.gen.ts` agrees with `manifest.yml`; no generated build file is tracked |
| c4_candidate_binding | `candidate_binding.mjs` bind and verify for the free and licensing candidates; cross-candidate verification must fail |
| c5_marketplace_pack | the cheap steps of CI Marketplace Pack: claims extract and consistency, marketplace and support doc gates, contacts, claims denylist, offline link check, privacy and security pack verdict |
| c7_pages_rebuild | runs `tools/build_pages.sh` at the repo root; `git status site/` must be empty, i.e. committed `site/**` equals a clean deterministic rebuild. The rebuilt output is left in the tree for review |
| c8_customer_wording | tracked `site/` and `atlassian/forge-app/docs/` must not contain `Candidate N`, `prep/candidate` or `dev/r77`. Allowlist (in `prefreeze_superseded.json` under `wording`): paths under enterprise, audit, staging, release, historical, history, archive; files with a `Wording notice` header in the first 40 lines |
| c6_stale_identifiers | SHA prefixes in `tools/release/prefreeze_superseded.json` must not appear in live surfaces (`docs/trust`, support docs, manifests, `src`, `tools`); historical records under `docs/enterprise` are not scanned |

When a FAIL is a stale generated file the check leaves the regenerated output in the tree: review, commit, re-run. When cutting a new candidate, add the previous candidate SHA to `prefreeze_superseded.json`.
Not covered (needs network or is slow): `forge lint` with the public app id (coordinator-side), full tsc/vitest suite, exact-SHA CI.

## Release consistency check (run this FIRST; it covers what prefreeze did not)

Prefreeze c1..c8 never ran `tools/pages_source_gates.sh`, so a changed `package-lock.json` with a stale `docs/evidence/baselines/package-lock.json.sha256` (step 10 of `enterprise_docs_gate.sh`) passed candidate preparation and failed only in the Validate Pages Publication workflow (Candidate 8e, hotfix3). `release_consistency_check.mjs` closes that gap: it maps what changed between a base ref and the head to the artifacts that must change with it, then runs the commands CI runs, in a throw-away scratch copy (your tree is not modified), impacted checks first, failing on the first stale artifact with its name and regenerate command.

    cd atlassian/forge-app && npm run release:consistency -- --base origin/prep/candidate8f        # working tree incl. uncommitted edits
    node tools/release/release_consistency_check.mjs --head <sha> --base <prev-sha> [--keep-going] [--only id,id] [--list] [--json] [--with-tsc] [--fix]

| Check | Mirrors | Stale artifact it names |
|---|---|---|
| lock_baseline, manifest_baseline | `enterprise_docs_gate.sh` step 10 | `docs/evidence/baselines/*.sha256` (`--fix` rewrites with `sha256sum`) |
| lock_sync | `npm ci` | `package-lock.json` vs `package.json` root dependencies |
| manifest_fingerprint | `tests/ci/manifest_fingerprint.test.ts` | `docs/enterprise/MANIFEST_FINGERPRINT.json` (never auto-fixed: needs the version-class decision) |
| pages_source_gates, pages_publication_tests | Validate Pages Publication, docs.yml | `site/` byte equality, trust-portal, claims, contacts, link gates |
| prefreeze_c1..c6, c8 (c9 is the baseline and Pages gate pair, run inside prefreeze itself) | this document, above | generated trust facts, traceability matrix, manifest and licence derivation, build artifacts, candidate binding, Marketplace Pack, superseded SHAs, wording |
| validate_docs, ui_naming_contract, reviewer_demo_guard | docs-gate and ci-core, reviewer_demo_guard | docs validator, UI naming contract, reviewer demo scripts (shellcheck required) |
| tsc (opt in `--with-tsc`) | ci-core type-check | type errors |

A missing tool (`shellcheck`, `rg`, `jq`) is a FAIL unless `--allow-missing-tools` is given, in which case the check is reported NOT_RUN. When the checked head predates the release tooling (older candidates), the checker's own copy of `prefreeze_check.mjs`, its config and `candidate_binding.mjs` is injected into the scratch copy. `--fix` runs the deterministic regenerate commands in YOUR tree for failed checks (baselines, trust facts, Pages build); a baseline refresh is bookkeeping, not release approval: record it in `CHANGELOG.md` and a forensics note.

Not covered (network, live or slow): `forge lint`, full vitest, cold install proof, `npm audit` (security-lite, ci-core gadget-ui audit), Marketplace readiness audit phase 10, production proof gate, secret and JWT history scans, and the measured operating-cost results (`docs/enterprise/OPERATING_COST_MEASUREMENTS_R76.*`, no offline generator exists). Branding and placeholder validators run only on manual dispatch and already fail on the lineage; they are not wired in.

### c9_baselines_and_pages (inside prefreeze)
`prefreeze_check.mjs` now also runs `c9_baselines_and_pages`: the `enterprise_docs_gate.sh` step 10 baseline-drift checks (lock and manifest), the lock/package.json sync check and `tools/pages_source_gates.sh` (including `build_pages.sh --check`), by calling the same check objects as `release_consistency_check.mjs` (no duplicate implementation). It uses the checked tree's own `candidate_binding.mjs`; the consistency tool injects release tooling only when a file is absent.

### Exact-SHA Core CI for a candidate
`ci-core.yml` push runs only when the pushed commit touches its path set and excludes `atlassian/forge-app/docs/**`, and one push trigger cannot carry different filters per branch, so a baseline- or docs-only final commit got no run (and `workflow_dispatch` is refused for the integration token). `ci-core-candidate.yml` fixes this: pushing to `release/candidate-*` or `prep/candidate*` calls the unchanged `ci-core.yml` as a reusable workflow with no path filter (Marketplace Readiness also covers `prep/candidate*`). The called workflow runs every step and gate of Core CI; nothing is skipped, softened or re-ordered, so no control is bypassed, and the normal path-filtered runs are unchanged. The workflow is read from the pushed commit, so it applies to candidates cut from a lineage that contains it (not to already frozen branches). Branch the candidate as `release/candidate-<id>` and push; the run is for the exact pushed SHA. Pages validation remains a pull_request check; c9 and the consistency tool cover it before pushing.
