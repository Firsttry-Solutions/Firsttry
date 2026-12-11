# Claims Register - Truth Audit System

**Version**: 5.0.0  
**Owner**: FirstTry Security Team  
**Last Updated**: 2026-12-05  
**Review Cycle**: Quarterly
**Doc ID**: FT-TRUST-014  

This register describes release 3.0.0, which was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

## Overview

The Claims Register maps every material security, privacy and operational claim made in FirstTry documentation to:

1. **Proof Type**: EVIDENCE (a file in the repository) or ATLASSIAN (an Atlassian documentation reference)
2. **Proof Pointer**: The exact file path or URL where the proof exists
3. **Validation Rule**: How the claim is verified
4. **Owner**: The team responsible for the claim's accuracy

Claims not in this register that use absolute language fail automated Truth Audit validation.

---

## Claims Register Table

| ClaimID | ClaimText | Scope | ProofType | ProofPointer | ValidationRule | Owner | LastReviewed |
|---------|-----------|-------|-----------|--------------|-----------------|-------|--------------|
| C001 | The app makes only GET requests to Jira and has no write scope (scopes: read:jira-user, read:jira-work, storage:app) | Mutations | EVIDENCE | docs/trust/RESOLVER_INVENTORY.md | Resolver inventory lists the Jira data read, the three scopes and the GET-only rule | Security | 2026-12-05 |
| C002 | No external network egress: no remote endpoints, no third-party services, no analytics, no web triggers, no scheduled triggers | Networking | EVIDENCE | docs/trust/SECURITY_OVERVIEW.md | Security page states the no-egress properties; an evidence collection is started by a Jira administrator selecting Refresh now (opening the app also stores a status record); egress evidence: the manifest declares no permissions.external and no remotes (tested in tests/security/egress_coverage_classes.test.ts), and a lexical source scan (tools/marketplace/scan_egress_calls.mjs) is a complementary cross-check that does not prove absence of egress | Security | 2026-12-05 |
| C003 | Stored evidence has a 90-day time-to-live that is not configurable; expired records are refused on read; Atlassian removes expired data asynchronously (documented up to 48 hours) | Retention | EVIDENCE | docs/trust/UNINSTALL_DELETION.md | Deletion page states the 90-day period, refusal on read and the Atlassian asynchronous removal | Operations | 2026-12-05 |
| C004 | Personal data is minimized: account IDs, display names and e-mail addresses are read in memory only and are not stored, logged or exported; Jira may contain personal data | PII Handling | EVIDENCE | docs/trust/DATA_CLASSIFICATION_AND_PII.md | Use exact language: "We minimize personal data; Jira may contain personal data; we avoid issue content storage; what is stored is schema-defined" | Privacy | 2026-12-05 |
| C005 | FirstTry engages Atlassian as its sub-processor for the Forge platform and no other sub-processor; the app has no egress, which does not mean Atlassian sub-processing or international transfers are absent | Subprocessors | ATLASSIAN | https://developer.atlassian.com/platform/forge/resources/Forge-Data-Processing-Addendum.pdf | Use exact language: "FirstTry engages Atlassian as its sub-processor for the Forge platform and no other sub-processor" | Operations | 2026-12-05 |
| C006 | Encryption in transit and at rest is provided by the Atlassian platform; FirstTry does not manage keys | Encryption | ATLASSIAN | https://developer.atlassian.com/platform/forge/storage/ | Reference Forge Storage as platform-provided encryption; do not claim FirstTry owns encryption | Operations | 2026-12-05 |
| C007 | Threat Model covers 12 threat scenarios with STRIDE taxonomy | Security Design | EVIDENCE | docs/trust/THREAT_MODEL.md | File must contain STRIDE table with exact 4 columns: Threat \| STRIDE \| Mitigation \| Residual Risk | Security | 2026-12-05 |
| C008 | Incident and vulnerability response is best-effort, normally within 2 business days, with no fixed response-time commitment | Operations | EVIDENCE | docs/operations/INCIDENT_RESPONSE_PLAN.md | Exact table format and caveat: best-effort and subject to Forge availability | Operations | 2026-12-05 |
| C009 | NO uptime SLA guaranteed; only best-effort support response | Service Level | EVIDENCE | docs/operations/SLA.md | Must include sections: "What We DONT Guarantee" (no uptime %) and "NO SLA CREDITS" rationale | Operations | 2026-12-05 |
| C010 | Scope enforcement via manifest.yml allowlist with CI/CD gate | Scope Control | EVIDENCE | docs/operations/CI_CD_EVIDENCE.md | Must document forge lint --strict and scope guard in CI pipeline | Engineering | 2026-12-05 |
| C011 | The evidence pack archive is built deterministically (the same evidence produces the same archive) | Export Integrity | EVIDENCE | docs/trust/EXPORT_SPEC.md | Export spec describes the pack contents, the manifest hashes and the offline verifier | Engineering | 2026-12-05 |
| C012 | Resolver inventory documents GET-only Jira access with 0 write operations | API Safety | EVIDENCE | docs/trust/RESOLVER_INVENTORY.md | File must list the Jira data read and state the GET-only rule | Security | 2026-12-05 |
| C013 | Platform dependency: Forge handles tenant isolation, data residency, uptime | Platform Dependency | ATLASSIAN | https://developer.atlassian.com/platform/forge/security/ | Must explicitly state: "Tenant isolation, encryption, uptime SLA provided by Atlassian Forge" | Operations | 2026-12-05 |
| C014 | Customer responsibilities: administrator access, evidence pack handling, retention, deletion, data residency | Shared Responsibility | EVIDENCE | docs/trust/CUSTOMER_RESPONSIBILITIES.md | Document 12 responsibility areas | Operations | 2026-12-05 |
| C015 | Control mapping to SOC2, ISO27k, CAIQ without certification claim | Compliance | EVIDENCE | docs/procurement/CONTROL_MAPPING_MATRIX.md | RED DISCLAIMER: "Mapped only; no certification claimed" on every page | Compliance | 2026-12-05 |
| C016 | We are not certified - not SOC2 compliant, not cloud fortified; no penetration test and no CAIQ response is claimed | Compliance | EVIDENCE | docs/procurement/ENTERPRISE_SECURITY_PACK_INDEX.md | Explicit text: "NOT certified, NOT SOC2 compliant, NOT cloud fortified" | Compliance | 2026-12-05 |
| C017 | Uninstall: Atlassian removes the app storage and keeps soft-deleted copies under its own retention policy (documented as 28 days); a Jira administrator can delete stored evidence in the app; because Atlassian removes expired time-to-live data asynchronously, evidence is not described as automatically deleted | Retention | EVIDENCE | docs/trust/UNINSTALL_DELETION.md | Explain that soft-delete retention after uninstall is controlled by Atlassian and cannot be shortened by the app | Operations | 2026-12-05 |
| C018 | No PII claim is false - Jira and FirstTry may contain personal data | PII | EVIDENCE | docs/trust/DATA_CLASSIFICATION_AND_PII.md | State that no pii claim is inaccurate; the deletion-confirmation record is pseudonymous personal data | Privacy | 2026-12-05 |
| C019 | Collection, export and deletion require the Jira global ADMINISTER permission, checked on the server with the invoking user's identity on every call; any error denies | Authorisation | EVIDENCE | docs/trust/SECURITY_OVERVIEW.md | Security page states the server-side check and deny-on-error behaviour | Security | 2026-12-05 |
| C020 | Evidence pack verification proves integrity, not authorship; the pack is unsigned | Export Integrity | EVIDENCE | docs/trust/EXPORT_SPEC.md | Export spec states what verification does and does not prove | Security | 2026-12-05 |
| C021 | The deletion-confirmation record holds a one-way SHA-256 binding of a random token and the administrator account ID, is stored for 10 minutes and is pseudonymous, not anonymous | PII | EVIDENCE | docs/trust/PRIVACY_POLICY.md | Privacy policy states the 10-minute period, the one-way binding and that it is not claimed anonymous | Privacy | 2026-12-05 |
| C022 | Support is best-effort, normally within 2 business days, via contact.us@opsiq.solutions | Support | EVIDENCE | docs/operations/SUPPORT_POLICY.md | Support page states the best-effort wording and does not promise other response targets | Operations | 2026-12-05 |
| C023 | Data stays in the customer's Atlassian-hosted Forge storage in the data-residency location of the host Jira site; FirstTry Solutions has no copy and no access path outside the installation | Data Location | EVIDENCE | docs/trust/FORGE_PLATFORM_DEPENDENCY.md | Platform dependency page states the data location | Privacy | 2026-12-05 |
| C024 | The Data Processing Agreement text should be reviewed by qualified legal counsel before reliance | Legal | EVIDENCE | docs/trust/DATA_PROCESSING_ADDENDUM.md | DPA page carries a visible counsel review notice | Compliance | 2026-12-05 |
| C025 | The Data Processing Agreement and the Terms of Service bind a customer only where the End User Terms for the installed app version incorporate them; the legal name, legal form, governing law and jurisdiction of the contracting party are not stated in the Trust Center until the Provider-Specific Terms state them | Legal | EVIDENCE | docs/trust/TERMS_OF_SERVICE.md | Both pages state how customers become bound and carry no legal name, legal form, governing law or jurisdiction | Compliance | 2026-12-05 |

---

## Verification status against deployed release 3.0.0

The claims above were written for release 3.0.0. A review of the 3.0.0 source and manifest (commit 4628a279) found the following; none of it is a hosted-runtime verification.

| Claim | Status for 3.0.0 |
|-------|------------------|
| C002 (no scheduled triggers; evidence only on Refresh now) | Supported for 3.0.0: the manifest declares no scheduled trigger. The repository main branch (2.14.0 development line) declares two and is not the deployed release. |
| C003 (90-day time-to-live, expired records refused on read) | Not verified: snapshot records are written without a time-to-live in the reviewed source. Do not rely on automatic expiry; status records, first-snapshot metadata, audit-snapshot records and the installation identifier have no expiry. |
| C017 (in-app deletion by a Jira administrator) | Known defect: completion can be reported while records written by earlier versions remain; the correction is not deployed. Uninstall behaviour is Atlassian's. |
| C019 (administrator permission checked on the server) | The resolvers for Refresh now, export and deletion are wrapped in an administrator check in the reviewed source; not verified in a hosted run. |
| Hash chain "tamper-evident" (LEDGER_CRYPTO_SPEC, SECURITY_OVERVIEW, THREAT_MODEL) | Not verified that every snapshot is registered; the chain does not prevent deletion or alteration by an administrator or Atlassian. |

---

## Banned Absolute Phrases

The following phrases are forbidden unless the exact claim is registered above:

- "**no pii**" (use: "minimize PII; Jira may contain PII")
- "**automatically deleted**" (use: "expires after 90 days; deletion by a Jira administrator")
- "**no subprocessors**" (use: "Atlassian is engaged as sub-processor for the Forge platform; no other sub-processor")
- "**guaranteed**" (use: "best-effort")
- "**certified**" (use: "control mapping", "claims register", "evidence documentation")
- "**compliant**" (use: "aligned with", "control mapping")
- "**cloud fortified**" (banned term; do not use)

Any banned phrase found in the enterprise documents must correspond to a registered claim in this table, or Truth Audit will fail.

---

## Truth Audit Procedure

1. **Parse**: truth_claims_gate.mjs reads this table
2. **Validate EVIDENCE proofs**: the file must exist at the ProofPointer
3. **Validate ATLASSIAN proofs**: the ProofPointer must be a https://developer.atlassian.com/ URL
4. **Scan docs**: search enterprise documents for banned phrases
5. **Cross-reference**: every banned phrase must map to a registered claim
6. **Fail-closed**: non-zero exit if any error
7. **Deterministic**: the same input always yields the same output

---

## Proof Inventory

### EVIDENCE Proofs (must exist in the repository)

| ProofPointer | File Status | Last Verified |
|--------------|-------------|----------------|
| docs/trust/SECURITY_OVERVIEW.md | Present | 2026-12-05 |
| docs/trust/RESOLVER_INVENTORY.md | Present | 2026-12-05 |
| docs/trust/THREAT_MODEL.md | Present | 2026-12-05 |
| docs/trust/DATA_CLASSIFICATION_AND_PII.md | Present | 2026-12-05 |
| docs/trust/UNINSTALL_DELETION.md | Present | 2026-12-05 |
| docs/trust/PRIVACY_POLICY.md | Present | 2026-12-05 |
| docs/trust/EXPORT_SPEC.md | Present | 2026-12-05 |
| docs/trust/FORGE_PLATFORM_DEPENDENCY.md | Present | 2026-12-05 |
| docs/trust/DATA_PROCESSING_ADDENDUM.md | Present | 2026-12-05 |
| docs/trust/CUSTOMER_RESPONSIBILITIES.md | Present | 2026-12-05 |
| docs/operations/INCIDENT_RESPONSE_PLAN.md | Present | 2026-12-05 |
| docs/operations/SLA.md | Present | 2026-12-05 |
| docs/operations/SUPPORT_POLICY.md | Present | 2026-12-05 |
| docs/operations/CI_CD_EVIDENCE.md | Present | 2026-12-05 |
| docs/procurement/CONTROL_MAPPING_MATRIX.md | Present | 2026-12-05 |
| docs/procurement/ENTERPRISE_SECURITY_PACK_INDEX.md | Present | 2026-12-05 |

### ATLASSIAN Proofs (external references)

| ProofPointer | Status |
|--------------|--------|
| https://developer.atlassian.com/platform/forge/policies-and-limits/#forge-app-policies | Referenced |
| https://developer.atlassian.com/platform/forge/storage/ | Referenced |
| https://developer.atlassian.com/platform/forge/security/ | Referenced |

---

## Claim Review Schedule

Claims are reviewed each quarter and whenever a release changes what the app reads, stores or exposes.

---

## Version History

| Version | Date | Changes | Reviewed By |
|---------|------|---------|-------------|
| 1.0 | 2026-02-26 | Initial Claims Register with 15 claims and banned phrases | Security Team |
| 5.0.0 | 2026-12-05 | Rewritten for release 3.0.0: personal data, retention, deletion, authorisation, support wording, data location and DPA claims | Security Team |
| 5.0.1 | 2026-12-05 | Added C025 on how the Terms and DPA bind customers | Security Team |

---

## Amendment Procedure

To add a new claim:

1. Gather evidence (a file path or an Atlassian docs URL)
2. Define the ValidationRule (what determines whether the claim is true)
3. Add a row to the Claims Register Table
4. Run truth_claims_gate.mjs to validate
5. Commit with a message of the form "Truth Audit: add claim CXxx - description"

To modify an existing claim:

1. Update ClaimText, ProofPointer or ValidationRule
2. Re-run truth_claims_gate.mjs
3. Update LastReviewed with today's date
4. Commit with a message of the form "Truth Audit: update claim CXxx - reason"
