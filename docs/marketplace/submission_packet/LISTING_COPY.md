# FirstTry Marketplace Listing Copy (repository reference text)

> **Scope (2026-12-10).** This text was corrected to the statements the repository supports (`docs/MARKETPLACE_LISTING.md`, `atlassian/forge-app/docs/trust/CLAIMS_REGISTER.md` C001-C010). It describes released version 3.0.0. The Marketplace listing itself is edited by the owner in the Partner Portal and is not changed by this file. Do not add wording beyond it; a release that changes what the app does needs this file, the claims register and the claims denylist changed together.

## App Title
FirstTry - Read-Only Jira Access Review

## Short Description
Read-only Jira access review: dated snapshots, findings to check and evidence packs with an offline integrity check.

## Full Description
FirstTry helps a Jira administrator run an access review on demand. Nothing is collected until an administrator starts it.

### What it does
- **Dated snapshots**: account counts by type, projects, groups, roles and permission schemes, stored in the app's own Forge storage.
- **Findings to check**: configurations worth reviewing, such as projects any signed-in user can browse. Findings are prompts, not verdicts.
- **Evidence pack**: a ZIP with a report, CSV files, a SHA-256 manifest and an offline checking script. The check shows the files are unchanged and consistent with each other. The pack is unsigned, so it does not show who made it.
- **Deletion**: an administrator can start a staged deletion. In 3.0.0 it does not remove every stored record type; a correction is being prepared.

### What it does not do
- It reads only the projects the app can see and does not verify that every project was read. Nested groups, issue-level security and per-user access are not evaluated.
- It does not change Jira, enforce access, approve access or monitor continuously.
- No security or compliance attestation is claimed.

### Technical Details
- **Scopes**: read:jira-user, read:jira-work and storage:app only; see manifest.yml
- **Network**: no external permissions and no remote module are declared
- **Data**: the app stores evidence snapshots and history in its own Atlassian-hosted storage

---

**Category**: to be chosen by the owner  
**Type**: Forge App  
**Support**: [link to support docs]
