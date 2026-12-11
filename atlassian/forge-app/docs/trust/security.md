# Security Overview

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual

Last updated: 2026-12-05

This short page summarises the topic for release 3.0.0 of the app and points to the authoritative page. The authoritative page is [Security](SECURITY_OVERVIEW.md).

---

## Security controls

Collection, export and deletion require the Jira global ADMINISTER permission, checked on the server with the invoking user's identity on every call; any error denies. The app has three scopes (`read:jira-user`, `read:jira-work`, `storage:app`), no write access to Jira, no egress and no web triggers. It declares two scheduled triggers (a daily drift monitor that touches only the app's own storage, and an opt-in weekly snapshot that is off by default); see the Security Overview.

## Data isolation

Evidence is stored in Forge storage in the customer's own installation, isolated by the Atlassian platform. FirstTry Solutions has no copy of it.

## Encryption

Encryption in transit and at rest is provided by the Atlassian platform. The app does not manage keys.

## Logging

The hosted logs contain no account IDs, names or e-mail addresses.

## Responsible disclosure

Report vulnerabilities privately; see the [Vulnerability Disclosure Policy](VULNERABILITY_DISCLOSURE_POLICY.md).

Questions: [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions)

<!-- BEGIN: GENERATED_FACTS -->
### Outbound Egress (Generated)

**Runtime external URL literals in src/:** 20

**Offline source scan:** Detected 20 external URL literal(s) in src/ (see tools/marketplace/inventory_external_urls.sh).

**Classification:** These are literal strings in the repository source and are not evidence of outbound calls. The primary egress control is the Forge manifest, which declares no external access; see the Security page.

### Security Contact (Generated)

**Security inquiries/reports:** contact.us@opsiq.solutions

For vulnerability reports, see [Vulnerability Disclosure Policy](vulnerability-disclosure.md).
<!-- END: GENERATED_FACTS -->
