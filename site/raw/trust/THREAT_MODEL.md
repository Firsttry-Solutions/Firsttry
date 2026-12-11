# Threat Model

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-007  

This document describes release 3.0.0, which was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

## Overview

This threat model uses the STRIDE framework to identify and assess threats to the app and its integration with the Atlassian platform. It lists 12 threat scenarios.

---

## STRIDE Analysis

| Threat | STRIDE | Mitigation | Residual Risk |
|--------|--------|-----------|----------------|
| **Collection, export or deletion by a non-administrator** | Elevation of Privilege | The Jira global ADMINISTER permission is checked on the server with the invoking user's identity (GET /rest/api/3/mypermissions) on every call; any error denies | Low |
| **Scope escalation** | Elevation of Privilege | The manifest declares three scopes only (read:jira-user, read:jira-work, storage:app); Forge enforces declared scopes; no write scope for Jira | Low (platform-enforced) |
| **Modification of Jira data through the app** | Tampering | The app makes only GET requests to Jira and has no write scope | Low |
| **Tampering with stored evidence** | Tampering | Snapshots are registered in a SHA-256 hash chain; a change, removal or reordering within the retained range is detectable | Medium (an actor with write access to the app's storage could rebuild a consistent chain) |
| **Evidence pack forgery** | Tampering | manifest.json records SHA-256 of every file; the offline verifier detects modification; the pack is unsigned and verification does not prove authorship | Medium (integrity, not authenticity) |
| **Data exfiltration to an external service** | Information Disclosure | The app has no egress, no remote endpoints, no third-party services, no analytics and no web triggers; its two scheduled triggers (daily drift monitor, opt-in weekly snapshot) make no outbound call | Low |
| **Disclosure of account identifiers** | Information Disclosure | Account IDs, names and e-mail addresses are read in memory only; not stored, not logged, not exported; deletion-confirmation record holds only a one-way hash | Low |
| **Cross-tenant access** | Information Disclosure | Per-installation Forge storage isolated by the platform | Low (platform-enforced) |
| **Replay or misuse of a deletion confirmation** | Repudiation / Tampering | Typed DELETE confirmation; confirmation bound to the administrator by a one-way hash; stored 10 minutes; replaced when used | Low |
| **Dependency vulnerability** | Tampering | Dependencies are audited as part of the build process (see CI/CD Evidence) | Medium (ongoing exposure) |
| **Forge or Jira Cloud outage** | Denial of Service | No mitigation by the app; availability depends on Atlassian; download an evidence pack to keep a copy | High (platform dependency) |
| **Jira API rate limiting** | Denial of Service | Rate limiting is enforced by the platform; a collection can fail and be retried by an administrator | Medium (platform-dependent) |

---

## Threat severity rating

| Rating | Criteria | CVSS | Action |
|--------|----------|------|--------|
| **Critical** | Exploitable with severe impact | 9.0 or above | Treated first; escalate to Atlassian if a platform issue |
| **High** | Significant impact | 7.0 to 8.9 | Fixed as a priority |
| **Medium** | Moderate impact; mitigations exist | 4.0 to 6.9 | Fixed in a regular release |
| **Low** | Minimal impact | Below 4.0 | Fixed in a regular release |

Fix timing is best effort and is not promised.

---

## What the app does not evaluate

Nested groups, issue-level security, per-user effective access and customer-account affiliation are not evaluated. Findings for team-managed projects are indicative only. Drift and baseline analysis are not part of this release.

---

## Mitigations by category

### Platform-enforced

- Scope validation and authentication of Jira requests
- Per-installation storage isolation
- Encryption in transit and at rest
- Rate limiting and infrastructure protection

### Provided by the app

- Server-side administrator authorisation on every call
- Read-only Jira access with three scopes
- No egress
- Hash chain, evidence pack manifest and offline verifier

### Customer-controlled

- Choosing the site's data-residency location
- Deciding who is a Jira administrator
- Securing downloaded evidence packs
- Deleting evidence or uninstalling the app

---

## References

- [Architecture](ARCHITECTURE.md)
- [Security](SECURITY_OVERVIEW.md)
- [Vulnerability Disclosure Policy](VULNERABILITY_DISCLOSURE_POLICY.md)
- [Incident Response Plan](../operations/INCIDENT_RESPONSE_PLAN.md)
