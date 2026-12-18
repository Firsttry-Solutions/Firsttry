# Pages: single publication (current architecture)

Supersedes `pages-pipeline-inventory.md` and `pages_authoritative_inventory.md` in this directory, which describe the earlier
two-deployer state and are kept as history. This file is a non-published developer document (the root `docs/` tree is not published).

## Current state
- One authoritative source: `atlassian/forge-app/docs/**`, chosen and ordered by `atlassian/forge-app/tools/pages_pack_manifest.json`.
- One build: `tools/build_pages.sh` (deterministic; `--check` byte-compares the committed derived `site/`).
- One deployer: `.github/workflows/docs.yml` (main only, `pages: write` only on its deploy job). `.github/workflows/pages-validate.yml` is read-only validation.
- `deploy-pages.yml` was renamed to `pages-validate.yml` and made read-only; `staticc.yml` and `static.yml.disabled` were removed (git history keeps them).

## Root docs/ was not live (verified 2026-11-30, HTTP status of https://firsttry-solutions.github.io/Firsttry/...)
`/privacy.html` 404, `/terms.html` 404, `/legal/PRIVACY_POLICY.md` 404, `/legal/privacy-policy.html` 404, `/support/support.html` 404,
`/marketplace/` 404, `/ops/README.html` 404; `/`, `/index.html`, `/trust/security-overview.html` 200 (the trust portal from `site/`).
The live site is byte-identical to `origin/main:site/index.html`, so removing `deploy-pages.yml` does not regress any live URL.
If a Marketplace listing points at a root-docs URL it was already returning 404.

## Operator runbook routes dropped from the portal
The 11 pages of the manifest group "Operator Runbooks" (routes `ops/README.html`, `ops/01_prereqs.html` ... `ops/10_known_limits.html`, doc ids
FT-OPS-000..010) are no longer built. They were never in the committed `site/`, their doc ids collide with `operations/*` (FT-OPS-001..011),
they carry no pack metadata and the existing source audit and artifact gates failed on them. The sources stay unchanged in `atlassian/forge-app/docs/ops/`.
To publish them again, give them unique doc ids and pack metadata, remove placeholder text, and re-add the nav group and publish dir.

## enterprise_docs_gate.sh is blocking
It runs in `tools/pages_source_gates.sh` (deployer and validation). Not verified in CI: its step 1 prerequisite check (forge CLI, trivy) is non-fatal
inside the gate because those tools are not installed on runners, so forge lint and trivy evidence are not checked there; step 11 only runs when a
`docs/evidence/*_release` bundle exists (none is committed). Baseline hashes in `docs/evidence/baselines` were re-generated (drift acknowledged, not reviewed): manifest.yml 9cd8c0a7b0b66237c62f3e665b8a62de83c4e92f86ad025bee9fb94503b18713 -> df0eb2362d5d88375f2b850e52308e047895080ef9c833368f4b36fad3016f0b (app.description and gadget title/description only), package-lock.json 45f4b853e558b60c93558edf83ba3fcdb704d952598ab554878061c8500a1362 -> 030b2b75b28adba6c77456f6f24eeaf29cf11e1c6e8515cded9223009d5e42e5 (commit 8352ecb5: about 60 bumps, 43 removed, 39 added, @forge/bridge 5.11.0 -> 5.17.0). No evidence bundle was regenerated, no change-management record exists, owner acknowledgement is pending. Details in forge-app `docs/CHANGELOG.md`.
The 13 supporting docs received metadata lines that state "not established" values (owner pending, review cycle not yet established); the gate only requires the fields to exist, and a test confirms a missing field still fails.

## Residual
- GitHub Actions are pinned by tag (`@v4`, `@v3`), not by commit SHA. No SHA was pinned because none can be verified offline from this repository. Pin to SHAs (and enable Dependabot for actions) as an owner decision.
- No CODEOWNERS entry protects `docs/CONTACTS_VERIFIED.json` and `.github/workflows/`; add one with branch protection.
