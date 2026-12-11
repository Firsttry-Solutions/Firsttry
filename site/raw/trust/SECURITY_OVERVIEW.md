# Security

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual (Interim updates after material security events or platform changes)
**Doc ID**: FT-TRUST-001  

This page describes release 3.0.0 of the Atlassian Forge app "FirstTry: Audit Evidence for Jira", published by FirstTry Solutions (Atlassian Marketplace vendor ID 971245818). Release 3.0.0 was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

> **Release scope.** These documents describe the deployed Marketplace release 3.0.0 (Marketplace app ID 21f0bae2-05f4-49ab-96a6-cc4f245bde86). The source on the repository's main branch is a development line (package version 2.14.0) whose manifest differs from the deployed release; where they differ, these documents follow the deployed release. Release 3.0.0 declares no scheduled triggers.

> **Verification status for release 3.0.0.** That every evidence snapshot is registered in the hash chain has not been verified for the deployed release. The chain detects change only to what it registers; it does not prevent a Jira administrator or Atlassian from deleting or altering stored records, and evidence packs are unsigned. "Tamper-evident" describes the chain only.


## What the app is

The app helps a Jira administrator collect access-governance evidence for their Jira site and export it as an evidence pack. It runs entirely on Atlassian's Forge platform.

---

## Security properties

### Server-side administrator authorisation

Collection ("Refresh now"), evidence-pack export and deletion require the Jira global ADMINISTER permission. The app checks the permission on the server, with the identity of the invoking user, by calling `GET /rest/api/3/mypermissions` on every call. If the check fails or returns any error, the action is denied.

Evidence collection, export and deletion are restricted to Jira administrators. The evidence summary shown on the dashboard is intended for Jira administrators.

### Read-only Jira access and three scopes

The app declares three scopes: `read:jira-user`, `read:jira-work` and `storage:app`. It has no write access to Jira.

### No egress

The app has no egress, no remote endpoints, no third-party services, no analytics, no web triggers and no scheduled triggers. An evidence collection is started by a Jira administrator selecting "Refresh now". Opening the app as any viewer also stores a small status record.

How this statement is evidenced:

- Primary control: the Forge manifest (`manifest.yml`) declares no external access. It has no `permissions.external` section and no `remotes` section. Under the Forge platform's network permission model, an app that declares no external fetch permission is not permitted to send requests to hosts outside Atlassian. A test in the repository (`tests/security/egress_coverage_classes.test.ts`) fails if either section appears in the manifest.
- Complementary control: an offline, lexical scan of the source (`tools/marketplace/scan_egress_calls.mjs`) classifies every call to a network primitive. It fails the claims check on an inline absolute URL (including a call split over several lines), and it fails on a call whose destination is a variable, a constructed string or a configuration value unless a reviewer has recorded that call in a short allowlist. The only reviewed calls are three requests from the admin page to its own address.
- Limits: the source scan is lexical. It does not prove the absence of egress, and it cannot see code generated at run time or a literal address passed to a helper that lives in a third-party package. Calls to Jira and to Forge storage through the Forge API are not network egress to a third party and are outside this scan. The statement above therefore rests on the manifest, with the scan as a cross-check.

### Minimal personal data

Account IDs, display names and e-mail addresses are read in memory during a collection to count and classify accounts. They are not stored, not logged and not exported. See [Privacy Policy](PRIVACY_POLICY.md).

### Storage and retention

Evidence is stored in Forge key-value storage in the customer's installation, in the data-residency location of the host Jira site. Records carry a 90-day time-to-live that is not configurable, and expired records are refused on read. A Jira administrator can delete all stored evidence in the app.

### Integrity chain and evidence pack

Each snapshot is registered in a tamper-evident SHA-256 hash chain. The evidence pack (ZIP) contains report.pdf, evidence.json, findings.csv, project_access.csv, group_project_access.csv, manifest.json (SHA-256 of every file), README.txt and verify.mjs. The verify.mjs offline verifier runs on Node 18 or later and needs no network.

Verification proves integrity, not authorship. The pack is unsigned, so verification shows that the files are consistent with each other and were not modified; it does not show who produced the pack. See [Export Spec](EXPORT_SPEC.md) and [Ledger Crypto Spec](LEDGER_CRYPTO_SPEC.md).

### Logging

The hosted logs contain no account IDs, names or e-mail addresses.

---

## Shared responsibility

- **Atlassian** operates the Forge runtime, the storage, encryption, tenant isolation and the Jira Cloud platform. See [Forge Platform Dependency](FORGE_PLATFORM_DEPENDENCY.md).
- **The customer** decides who is a Jira administrator, chooses the Jira site's data-residency location, and protects evidence packs that it downloads. See [Customer Responsibilities](CUSTOMER_RESPONSIBILITIES.md).
- **FirstTry Solutions** builds and maintains the app within the properties above.

---

## What is not claimed

- No security or privacy certification is claimed. The app is NOT certified, NOT SOC 2 compliant and NOT cloud fortified, and no ISO certification is claimed.
- No CAIQ (Consensus Assessments Initiative Questionnaire) response is published.
- No penetration test has been performed or is claimed.
- The evidence pack is not signed and does not prove who produced it.
- Nested groups, issue-level security, per-user effective access and customer-account affiliation are not evaluated. Findings for team-managed projects are indicative only. Drift and baseline analysis are not part of this release.

---

## Reporting a vulnerability

Send a private report to [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions) with "Security" in the subject line. Describe the issue and how to reproduce it. Do not include evidence packs, account data or secrets. Please do not disclose the issue publicly before we have had a chance to fix it. See the [Vulnerability Disclosure Policy](VULNERABILITY_DISCLOSURE_POLICY.md).

Vulnerabilities in the Atlassian Forge platform or in Jira Cloud itself should be reported to Atlassian.

---

## References

- [Security Contact](SECURITY_CONTACT.md)
- [Threat Model](THREAT_MODEL.md)
- [Architecture](ARCHITECTURE.md)
- [Data Flow](DATA_FLOW.md)
- [Resolver Inventory](RESOLVER_INVENTORY.md)
- [Procurement index](../procurement/ENTERPRISE_SECURITY_PACK_INDEX.md)
