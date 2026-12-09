# Manifest Scopes Reference

**Auto-generated from:** `manifest.yml`
**Provenance:** generation time, commit and evidence directory are recorded in the run's PROVENANCE.json, not in this file, so regenerating an unchanged tree reproduces it byte for byte.

<!-- BEGIN: GENERATED -->

This file documents the Forge permission scopes declared in the app manifest.

## Declared Scopes

| Scope | Purpose |
|-------|---------|
| `read:jira-user` | Read user profile information from Jira |
| `read:jira-work` | Read issue, project, and work data from Jira |
| `storage:app` | Store app configuration and audit trail in Forge storage |
| `report:personal-data` | See [access-scope-and-permissions.md](../access-scope-and-permissions.md) for details |


## Notes

- Scopes are extracted directly from `manifest.yml` `permissions.scopes` section
- Purpose descriptions are heuristic; see [access-scope-and-permissions.md](../access-scope-and-permissions.md) for detailed justification
- This file is regenerated via `tools/marketplace/regenerate_trust_facts.sh`

<!-- END: GENERATED -->
