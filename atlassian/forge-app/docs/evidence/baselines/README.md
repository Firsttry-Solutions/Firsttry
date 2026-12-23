# Baseline Anchors

This directory contains immutable baseline files used for drift detection in the enterprise documentation and evidence package.

## Purpose

Baselines establish a cryptographic anchor point for critical files. Any change to these files must be:
1. Documented via change management policy (`docs/operations/CHANGE_MANAGEMENT_POLICY.md`)
2. Committed to git with justification
3. Reflected in a new evidence bundle release

## Files

- **manifest.yml.sha256**: SHA256 hash of `manifest.yml` (app scopes declaration)
- **package-lock.json.sha256**: SHA256 hash of `package-lock.json` (dependency lock)

## Drift Detection

The enterprise docs gate (`tools/enterprise_docs_gate.sh`) validates that:
```
sha256sum manifest.yml == content of manifest.yml.sha256
sha256sum package-lock.json == content of package-lock.json.sha256
```

If either check fails, the gate exits non-zero and evidence regeneration is required.

## Updating Baselines

When manifest or package-lock must change:
1. Update the file in the repo
2. Generate new baseline hashes: `sha256sum manifest.yml > docs/evidence/baselines/manifest.yml.sha256`
3. Document the change in `CHANGELOG.md`
4. Regenerate evidence: `bash tools/generate_enterprise_evidence.sh`
5. Commit all changes (baselines + evidence + changelog)

## Retention Policy

Baselines are retained indefinitely as part of the repository history. Historical baselines can be recovered from git.

---

**Version**: 4.4.2  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-02-26  
**Review Cycle**: Annual (changes trigger interim updates via change management policy)

## R18 baseline change (2026-12-02)
`manifest.yml.sha256` updated for two reviewed manifest edits: runtime `nodejs20.x` to `nodejs22.x` (candidate, not validated on a Forge environment) and the gadget description no longer claims "real-time".

## R76 baseline refresh (2026-12-09, owner-authorised, forensically verified)
`manifest.yml.sha256` and `package-lock.json.sha256` refreshed after the verification in `docs/enterprise/BASELINE_REFRESH_FORENSICS_R76.md` (candidate `integration/r76g` 6ec76d9e). Scopes unchanged; no egress, licensing block or web trigger; new storage entities, one hourly scheduled trigger and one queue consumer; `@forge/api` 8.5.1, `@forge/events` 3.0.11, `@forge/kvs` 2.1.3.

## Advisory baseline refresh: css-what 8.1.0 (2026-12-10)
`package-lock.json.sha256` refreshed after the `css-what` override (package.json `overrides`: `css-what` 8.1.0) for GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942 and GHSA-9j36-46c5-8qff. Verified: the lockfile diff contains only the `node_modules/css-what` entry (6.2.2 to 8.1.0; engines node >=20.19.0, funding type) and its integrity equals `npm view css-what dist.integrity` for version 8.1.0. `manifest.yml.sha256` unchanged. `css-what` is tooling-only (cheerio/css-select, via @forge/manifest) and never in a backend handler bundle.

## Lint toolchain baseline refresh (2026-12-10)
`package-lock.json.sha256` refreshed after adding the lint toolchain (devDependencies eslint 10.16.0, @eslint/js, typescript-eslint, globals; override eslint>ajv 6.15.0). Verified: the lockfile diff against the previous integration head only adds entries (no removed lines); `css-what` stays 8.1.0 (override intact); `npm audit` (all and --omit=dev) reports 0 vulnerabilities. `manifest.yml.sha256` unchanged.

## Dependency-security baseline refresh: parse5 8.1.1 and domutils 4.1.2 family (2026-12-23)
`package-lock.json.sha256` refreshed (bookkeeping, not release approval). The parse5 refresh of 5fe361ad did not update this anchor; this refresh covers both lockfile changes. Cause: GHSA-wp8c-jm64-5g84 and the six domutils advisories (GHSA-42h4-gpjh-8xhf, GHSA-67qx-9g9r-35qr, GHSA-qx47-vpjg-465w, GHSA-f3vc-4w2g-4762, GHSA-5pwf-qwq7-cwxj, GHSA-pvqx-4ghw-x6gp). Remedy: supported upstream upgrades (@forge/api 8.6.1, @forge/bridge 7.5.1, @forge/events 3.0.13, which pull @forge/manifest 13.11.0 and remove Cheerio from the production tree) and removal of the now-unneeded css-what, parse5-htmlparser2-tree-adapter, parse5-parser-stream and glob overrides. `manifest.yml` is unchanged.

## Dependency-security baseline refresh: undici 7.30.5 lock refresh (2026-12-23)
`package-lock.json.sha256` refreshed (bookkeeping, not release approval). The lockfile diff of this refresh is the `node_modules/undici` entry only (7.30.2 to 7.30.5, inside jsdom's declared `^7.25.0` range, no override). Cause: the upstream undici 7.30.4 security release (including GHSA-pj2v-wx4q-45vc and GHSA-qpmw-hmf2-3j36); undici is development-only in this tree (jsdom). A zero npm audit result is supplementary and is not proof that upstream advisories do not apply.
