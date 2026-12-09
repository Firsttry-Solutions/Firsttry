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
