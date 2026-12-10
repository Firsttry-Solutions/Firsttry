# Product Boundaries

**Classification**: Public (Marketplace Review)
**Verified against the code**: 2026-11-29

This document states what the app in `atlassian/forge-app/` does and does not do. Earlier versions listed scheduled collection every 5 minutes, 90-day deletion, issue and workflow reading, and a ban on `/rest/api/3/user/*`; the code does not match those statements.

---

## What the app does

- **Reads** (administrator-triggered access review): the Jira user list (`/rest/api/3/users/search`), per-user group membership (`/rest/api/3/user/groups`), and the project list (`/rest/api/3/project/search`), using the app's identity. The administrator-permission check calls `/rest/api/3/mypermissions` as the viewing user.
- **Stores** a point-in-time record in the app's Forge storage (counts; account IDs of members of `jira-administrators`; up to 10 "public" project keys; heuristic indications).
- **Displays** the stored record in a dashboard gadget.
- **Exports** the stored record as a ZIP of report files, for Jira administrators.

## What the app does not do

| Not done | Basis |
|----------|-------|
| Write to Jira | No Jira write scope in `manifest.yml`; every Jira request in the reachable code is a GET |
| Send data to external hosts | No `permissions.external` or `remote` module in the manifest; no external HTTP client in the reachable code |
| Read issue descriptions, comments, attachments or custom field values | No such request in the reachable code |
| Read workflow definitions or permission schemes | No such request in the reachable code |
| Collect evidence every 5 minutes, daily or weekly in a way that reaches the gadget or export | The daily function records a failed run; the weekly function is off by default and its output is not read by the gadget or export |
| Detect drift or compute a compliance score | Drift collection is not implemented (`FT_DRIFT_COLLECTION_NOT_IMPLEMENTED`); no score is computed or shown |
| Delete stored data | No clean-up or retention job is wired to the manifest |
| Hide user identity data | The scan reads display names and email addresses in memory; the stored record keeps account IDs |
| Provide tamper-evident or signed exports | Digests are content digests computed and stored by the app. Several app-computed hashes covered top-level fields only (nested fields not covered) until hash version hv:2; legacy records keep that weaker coverage and re-hashing does not retroactively authenticate fields the original hash did not cover. The signed enterprise pack and its offline verifier use recursive canonicalisation. Internal hash consistency is not independently authenticated evidence. |
| Seal or notarise a review | Seal Review is not available in this build |

## Who can do what

| Action | Who |
|--------|-----|
| View the gadget and stored record | Any user who can view the dashboard |
| Run Access Review, export, change configuration or schedule | Jira administrators (checked on the server) |
| Install or uninstall the app | Jira site administrators |

## Data scope

The scan keeps: total and active user counts, project count, account IDs of members of the group `jira-administrators` (first 10 listed), keys of up to 10 projects flagged "public", and labelled heuristic indications. It does not keep project inventories, permission schemes, role memberships or issue data.
