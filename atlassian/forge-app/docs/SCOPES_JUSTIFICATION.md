# Scopes Justification

**Document Type**: Customer + Reviewer
**Audience**: Enterprise security, marketplace reviewers
**Purpose**: State what each scope declared in `manifest.yml` is used for
**Verified**: against `manifest.yml` and the source on 2026-11-29

---

## Scopes Declared in Manifest

`manifest.yml` declares three scopes under `permissions.scopes`.

| Scope | Used for | Where |
|-------|----------|-------|
| `read:jira-user` | User search (`GET /rest/api/3/users/search`) and per-user group lookup (`GET /rest/api/3/user/groups`) made by the administrator-triggered access review. These responses include display names, email addresses and account IDs; the app reads them in memory and stores counts and account IDs. | `src/resolvers/ft_runAccessIntelligence_v1.ts` |
| `read:jira-work` | Project listing (`GET /rest/api/3/project/search`) for the access review; project and field metadata for the optional weekly snapshot; the administrator-permission check (`GET /rest/api/3/mypermissions?permissions=ADMINISTER`). | `src/resolvers/ft_runAccessIntelligence_v1.ts`, `src/security/requireJiraAdmin.ts`, `src/collect/jiraConfigCollector.ts` |
| `storage:app` | The app's own Forge storage: stored scan records, snapshot pointers, export metadata, configuration. | `src/resolvers/`, `src/phase6/` |

Earlier versions of this document stated that exactly two scopes are declared and that the app does not access user personal data. Both statements were incorrect for this build: three scopes are declared and the scan reads user email addresses and display names.

---

## Scopes Not Requested

- No Jira write scope (`write:jira-work` or any other modification scope).
- No external or third-party scope; the manifest declares no `permissions.external` and no `remote` module.

---

## Minimality

The scopes match the calls the code makes. Whether each is the minimum Atlassian scope for the REST endpoints used is documented by Atlassian and has not been re-verified here.

---

## References

- [EXTERNAL_APIS.md](EXTERNAL_APIS.md) - Outbound network policy
- [SECURITY.md](SECURITY.md) - Security model and trust boundaries
- [DATA_RETENTION.md](DATA_RETENTION.md) - What data is stored
- [Manifest Scopes](trust/generated/manifest_scopes.md) - Generated scope listing
