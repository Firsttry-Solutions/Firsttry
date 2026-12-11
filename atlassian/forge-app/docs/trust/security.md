# Security Overview

**Version**: Not versioned (supporting page outside the versioned enterprise pack)  
**Owner**: FirstTry (named owner pending)  
**Last Updated**: Not recorded in this page (see git history)  
**Review Cycle**: Not yet established  

> **Implementation status (2026-11-29).** This document was written for an earlier design and has not been reconciled with the code in `atlassian/forge-app/`. Where it describes scheduled or automatic evidence collection, drift or compliance monitoring or scoring, 90-day or other age-based retention or deletion, an immutable, signed or tamper-evident ledger or export, 5-minute, 15-minute or daily cadences, or user data that is not accessed, treat that text as design intent, not shipped behaviour. What the app does today: a Jira administrator runs an access review (user list, membership of the group `jira-administrators`, project list) from a dashboard gadget; the app stores the result in its Forge storage and the administrator can export it as a ZIP; the app deletes no stored data; the daily drift function records a failed run and the weekly snapshot function is off by default; exports are not tamper-evident; the scan reads user display names and email addresses in memory and stores account IDs. See `README.md` in the app root and `docs/README.md` for the current statement.

**Last updated: 2026-03-02**

> This document provides a security overview for FirstTry. For comprehensive technical details, see **[SECURITY_OVERVIEW.md](SECURITY_OVERVIEW.md)** and **[THREAT_MODEL.md](THREAT_MODEL.md)**.

## Security controls

FirstTry implements defense-in-depth security:

- **Forge platform isolation**: Runs in Atlassian's sandboxed Forge environment
- **Read-only by default**: All Jira API access uses read-only scopes
- **Deterministic processing**: Reproducible outputs for audit trail integrity
- **Fail-closed architecture**: Any security violation terminates immediately

**Note:** External URL patterns detected in source code are used for input validation (see Outbound Egress section below for details).

## Data isolation

- **Per-tenant storage**: All data isolated using Forge tenant keys
- **No cross-tenant access**: Tenant context enforced at platform level
- **No shared state**: Each scan execution is isolated
- **Memory isolation**: Stateless functions prevent data leakage

See **[Access Scope & Permissions](access-scope-and-permissions.md)** for scope details.

## Encryption

Data in transit and at rest is protected by Atlassian Cloud / Forge platform controls (e.g., TLS in transit; platform-managed encryption at rest). This app does not implement custom cryptography.

- **In-transit**: All communication over TLS 1.2+ (enforced by Atlassian)
- **At-rest**: Forge storage encrypted by Atlassian platform
- **No encryption keys managed**: Fully delegated to Forge platform

## Logging

- **Audit trail**: All scan executions logged with timestamps
- **No PII in logs**: Logs contain only metadata (timestamps, entity counts)
- **Forge platform logs**: Managed by Atlassian, not accessible to FirstTry team
- **Customer-side logging**: Jira audit logs capture all API access

## Responsible disclosure

We follow coordinated vulnerability disclosure:

1. **Report security issues**: See [Vulnerability Disclosure](vulnerability-disclosure.md)
2. **90-day disclosure timeline**: Work with us to fix issues before public disclosure
3. **Safe harbor**: Good-faith testing will not result in legal action
4. **Recognition**: Hall of fame for security researchers (optional)

---

**For comprehensive technical details, see:**
- [SECURITY_OVERVIEW.md](SECURITY_OVERVIEW.md) - Full security architecture
- [THREAT_MODEL.md](THREAT_MODEL.md) - Threat analysis and mitigations
- [ARCHITECTURE.md](ARCHITECTURE.md) - System architecture

<!-- BEGIN: GENERATED_FACTS -->
### Outbound Egress (Generated)

**Runtime external URL literals in src/:** 1

**Offline source scan:** Detected 1 external URL literal(s) in src/ (see tools/marketplace/inventory_external_urls.sh).

**Classification:** The shipped source declares no external service URL literal other than the JSON Schema identifier allow-listed in tools/marketplace/runtime_url_allowlist.json (the former webhook validation module was removed in LMR-01). The app makes no outbound request to a customer-configured destination.

**Note:** This scan detects literal strings only. Dynamic URL construction or environment-based configuration is not detected.

### Security Contact (Generated)

**Security inquiries/reports:** *security contact channel being set up*

For vulnerability reports, see [Vulnerability Disclosure Policy](vulnerability-disclosure.md).
<!-- END: GENERATED_FACTS -->
