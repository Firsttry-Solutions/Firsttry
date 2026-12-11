# Access Scope and Permissions

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual

Last updated: 2026-12-05

This short page summarises the topic for release 3.0.0 of the app and points to the authoritative page. The authoritative page is [Security](SECURITY_OVERVIEW.md).

---

## Forge scopes

The app declares three scopes: `read:jira-user`, `read:jira-work` and `storage:app`.

## Read-only guarantees

The app has no write access to Jira and makes only GET requests to Jira. Collection, export and deletion require the Jira global ADMINISTER permission, checked on the server on every call.

## Network access

The app has no network egress, no remote endpoints and no web triggers. It declares two scheduled triggers, a daily drift monitor that uses only the app's own Forge storage and a weekly snapshot that is opt-in and off by default. Neither needs a scope beyond the three listed above.

## External services

The app calls no external or third-party service and uses no analytics.

Questions: [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions)

<!-- BEGIN: GENERATED_FACTS -->
### Scopes (Generated)

**Manifest scopes (from this repository's manifest.yml):**
- `read:jira-user, read:jira-work, storage:app`

**Purpose:**
- `read:jira-user`: Read the Jira user list during an administrator-started collection
- `read:jira-work`: Read project, project role, group and permission scheme configuration
- `storage:app`: Store evidence and integrity records in the app's own storage

### Write Capabilities (Generated)

**Webtrigger:** No
**Storage API calls detected:** 100

The app has no write access to Jira. It writes only to its own storage in the customer's installation.
<!-- END: GENERATED_FACTS -->
