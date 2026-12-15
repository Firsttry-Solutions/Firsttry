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

The app has no network egress, no remote endpoints, no web triggers and no scheduled triggers.

## External services

The app calls no external or third-party service and uses no analytics.

Questions: [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions)

<!-- BEGIN: GENERATED_FACTS -->
### Scopes (Generated)

**Manifest scopes:**
- `read:jira-user, read:jira-work, storage:app`

**Purpose:**
- `read:jira-user`: Read user profile information
- `read:jira-work`: Read issue and project data
- `storage:app`: Store app configuration and audit trail

### Write Capabilities (Generated)

**Webtrigger:** No
**Storage API calls detected:** 100

This app uses Forge storage API for audit trail and configuration. While scopes are read-only for Jira data, the app can write to its own isolated storage partition.
<!-- END: GENERATED_FACTS -->
