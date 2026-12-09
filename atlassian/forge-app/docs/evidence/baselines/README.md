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

## R76H Track C baseline change (2026-12-09)
`manifest.yml.sha256` updated for exactly two reviewed manifest additions versus integration/r76h 072a4cb4 (previous hash 181abc6c...): (1) scope `report:personal-data` under `permissions.scopes` (privacy reporting, `ENTERPRISE_PRIVACY_REPORTING` default OFF; a scope addition is a MAJOR version needing admin consent, DOCUMENTED); (2) one `jira:globalPage` module `firsttry-evidence-auditor-page` (resource `govGadget2141`, resolver function `get-status-snapshot-fn`, `unlicensedAccess: [unlicensed]`, never `anonymous`). No other manifest line changed; `package-lock.json.sha256` unchanged. Candidate branch `feature/track-c-r76h`, not merged, not deployed.
