# Secret scanning coverage (R77 SECIMP)

Scope: permanent full-history secret scanning, supply-chain licence gate and SBOM.
Workflow: `.github/workflows/security-history.yml` (weekly Monday 04:17 UTC, manual dispatch, PRs touching `repo-root/tools/security/**`, `.gitleaks.toml`, the workflow itself).
Scripts: `repo-root/tools/security/` (repo root). Config: `.gitleaks.toml` (extends the full gitleaks default ruleset; no rule disabled).

## Gate semantics
- `gitleaks-history`: `gitleaks detect --log-opts=--all --redact` over all refs. Any finding not in `repo-root/tools/security/secret_allowlist.json` fails the job. Output is rule / file:line / commit / fingerprint only (`--redact`, summary strips raw fields).
- Allowlist: per-fingerprint entries only (`commit:file:rule:line`). Each needs classification in {SYNTHETIC_FIXTURE, RESOLVER_OR_SYMBOL_NAME_MATCH, EXPIRED_TOKEN}, justification (>=20 chars), reviewedBy, reviewedAt; optional expiry. `GENUINE_CREDENTIAL` and `UNRESOLVED` are rejected by the validator and therefore keep the gate RED. No path/regex allowlists exist, so no rule can be silenced wholesale.
- `trufflehog-verified`: TruffleHog `--only-verified --fail` on history: fails only on credentials that a provider confirms are LIVE. Built in CI from the pinned module version `v3.82.13` (Go sumdb-verified) instead of a third-party action, because action SHAs could not be resolved from the restricted authoring environment (GitHub API/releases blocked). If the owner prefers `trufflesecurity/trufflehog`, pin it by full commit SHA resolved from an unrestricted machine.
- `supply-chain`: licence gate + CycloneDX SBOM (see below).

## Current state (measured at Candidate 8c 02274e04, gitleaks v8.18.4, 3852 commits, 6m11s)
The gate is RED by design: 1693 findings in 92 files / 131 commits (generic-api-key 1416, aws-access-token 137, jwt 108, private-key 20, stripe-access-token 6, atlassian-api-token 3, square-access-token 3). The allowlist is intentionally EMPTY: classification (SECHIST triage, `/home/user/firsttry-private/r77/security/secret_history_triage.json`) was not available when this was written. Wire only SYNTHETIC_FIXTURE / RESOLVER_OR_SYMBOL_NAME_MATCH / EXPIRED_TOKEN entries with justification; GENUINE_CREDENTIAL and UNRESOLVED remain failing until the owner rotates/revokes and records resolution. Observation: history contains a committed `.venv-build/` (botocore example files produce aws/square matches) and docs/scripts that quote example patterns; these are candidates for classification, not pre-approved.

## Local tooling availability (authoring sandbox)
- gitleaks: `go install github.com/zricethezav/gitleaks/v8@v8.18.4` works via proxy.golang.org (GitHub releases/API are 403). Used to produce the numbers above.
- TruffleHog: GitHub releases blocked; `go install` fails (module has replace directives); module zip is fetchable from proxy.golang.org and `go build` is feasible but the sandbox had ~5 GB free and the build hit ENOSPC, so it was NOT run locally. TruffleHog results therefore do not exist yet; the CI job is untested until first run.
- actionlint v1.7.1: installed the same way; workflow passes.

## Coverage limits (be explicit)
| | gitleaks (regex + entropy) | TruffleHog (detectors + verification) |
|---|---|---|
| Detects | known-format tokens, generic key/entropy patterns, private key blocks | provider-specific formats |
| Live verification | none: cannot say if a hit is still valid | yes (`--only-verified`), needs egress to providers |
| False positives | high on generic-api-key (resolver/symbol names, fixtures) | low when verified-only |
| Misses | credentials without a recognisable pattern; verified-but-low-entropy secrets | unverifiable/internal secrets, expired-but-reusable patterns |
| Blind spots (both) | secrets outside git history (CI variables, Forge env, third-party dashboards), binary/encoded blobs, force-pushed or never-pushed history, other repos |
A clean run is evidence of absence only for the covered patterns in reachable git history, not proof that no secret was ever exposed. Verification by TruffleHog transmits candidate credentials to their providers (read-only check); acceptable for CI, do not run it on third-party data.

## Licence gate and SBOM
- `repo-root/tools/security/check_licenses.mjs` reads `package-lock.json` (and `src/gadget-ui/package-lock.json`), production (non-dev) packages only, against `repo-root/tools/security/licence_allowlist.json` (allowed SPDX ids, denied copyleft patterns, justified per-package exceptions). Unknown/missing/UNLICENSED/copyleft fail. Result at 8c: forge-app 164 prod packages PASS (MIT 99, Apache-2.0 30, BSD-2 10, BlueOak 6, ISC 5, BSD-3 1, 0BSD 1, Python-2.0 1, 10 `@forge/*` under Atlassian terms, 1 png-js missing field/MIT file; exceptions justified); gadget-ui 2 PASS.
- SBOM: `npm sbom --sbom-format cyclonedx --omit dev --package-lock-only` -> `sbom.cdx.json` (CycloneDX 1.5; 145 components at 8c), validated by `sbom_validate.mjs` (parses, name/version/purl present), uploaded as CI artifact `sbom-and-licences`. Not committed (regenerable).
