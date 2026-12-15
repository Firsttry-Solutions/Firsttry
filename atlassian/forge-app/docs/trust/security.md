# Security Overview

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual

Last updated: 2026-12-05

This short page summarises the topic for release 3.0.0 of the app and points to the authoritative page. The authoritative page is [Security](SECURITY_OVERVIEW.md).

---

## Security controls

Collection, export and deletion require the Jira global ADMINISTER permission, checked on the server with the invoking user's identity on every call; any error denies. The app has three scopes (`read:jira-user`, `read:jira-work`, `storage:app`), no write access to Jira, no egress, no web triggers and no scheduled triggers.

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

**Runtime external URL literals in src/:** 4

**Offline source scan:** Detected 4 external URL literal(s) in src/ (see tools/marketplace/inventory_external_urls.sh).

**Classification:** The shipped source declares no external service URL literal other than the JSON Schema identifier allow-listed in tools/marketplace/runtime_url_allowlist.json (the former webhook validation module was removed in LMR-01). The app makes no outbound request to a customer-configured destination.

**Note:** This scan detects literal strings only. Dynamic URL construction or environment-based configuration is not detected.

### Security Contact (Generated)

**Security inquiries/reports:** contact.us@opsiq.solutions

For vulnerability reports, see [Vulnerability Disclosure Policy](vulnerability-disclosure.md).
<!-- END: GENERATED_FACTS -->
