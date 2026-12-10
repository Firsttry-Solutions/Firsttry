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

## Production hotfix lineage baseline refresh (2026-12-10, owner-ordered, forensically verified)
`manifest.yml.sha256` and `package-lock.json.sha256` refreshed on the production hotfix lineage (base fa4c4fc9 plus the css-what 8.1.0 override). Both baselines were stale before the hotfix: they still anchored the states of ab65b5be (manifest) and ece01b37 (lock), and the reviewed changes made since were never anchored.
- `manifest.yml` (5816a6f8...): the only change since the anchored state is the added `app.storage.entities` declaration `ftlock` (commit 6c9ec457). Scopes, modules, permissions, egress and triggers are unchanged.
- `package-lock.json` (dcbc855d...): changes since the anchored state are `@forge/api` 7.0.0 to 8.5.1, `@forge/kvs` (new) 2.1.3, `@forge/util` (new) 4.1.0, `@forge/auth` 0.0.9 to 1.0.0, `@forge/storage` removed, and `css-what` 6.2.2 to 8.1.0 (override; clears GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942, GHSA-9j36-46c5-8qff).
