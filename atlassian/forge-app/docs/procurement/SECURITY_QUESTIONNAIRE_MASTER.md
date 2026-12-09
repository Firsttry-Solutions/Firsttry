# Security Questionnaire Master

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-09  
**Review Cycle**: Annual
**Doc ID**: FT-PROC-002  

---

## How to Use

This document contains pre-answered security questionnaire items for vendor diligence. Copy relevant Q&A into your vendor assessment tool or procurement system. Each answer references supporting documentation.

The answers describe release 3.0.0 of the app. Release 3.0.0 was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

## General Information

**Q: What is the app?**  
A: "FirstTry: Audit Evidence for Jira" is an Atlassian Forge app that lets a Jira administrator collect access-governance evidence and export it as an evidence pack. See [SECURITY_OVERVIEW.md](../trust/SECURITY_OVERVIEW.md).

**Q: Who publishes the app?**  
A: FirstTry Solutions, Atlassian Marketplace vendor ID 971245818 (listing 3096130889, app key `com.firsttry.audit-evidence-jira`).

**Q: Is the app certified (SOC2, ISO27k, etc.)?**  
A: **No**. The app is NOT certified. No penetration test has been performed and no CAIQ response is published. We provide documentation of what the app does. See the disclaimer in [ENTERPRISE_SECURITY_PACK_INDEX.md](ENTERPRISE_SECURITY_PACK_INDEX.md).

---

## Scope and Data

**Q: What data does the app access?**  
A: During an evidence collection that a Jira administrator starts, it reads the Jira user list (account ID, display name, e-mail address, account type) in memory to count and classify accounts, and it reads projects, project roles, groups and permission schemes. Account IDs, names and e-mail addresses are not stored, not logged and not exported. See [DATA_FLOW.md](../trust/DATA_FLOW.md) and [DATA_CLASSIFICATION_AND_PII.md](../trust/DATA_CLASSIFICATION_AND_PII.md).

**Q: What scopes does the app request?**  
A: `read:jira-user`, `read:jira-work` and `storage:app`. It has no write access to Jira. See [RESOLVER_INVENTORY.md](../trust/RESOLVER_INVENTORY.md).

**Q: Does the app perform any write operations against Jira?**  
A: **No**. The app makes only GET requests to Jira. See [RESOLVER_INVENTORY.md](../trust/RESOLVER_INVENTORY.md).

**Q: Does the app make external network calls?**  
A: **No**. The app has no egress, no remote endpoints, no third-party services, no analytics, no web triggers and no scheduled triggers. Evidence is collected only when a Jira administrator selects "Refresh now". See [SECURITY_OVERVIEW.md](../trust/SECURITY_OVERVIEW.md).

**Q: Who can collect, export and delete evidence?**  
A: Jira administrators only. The Jira global ADMINISTER permission is checked on the server with the invoking user's identity on every call, and any error denies the action. See [SECURITY_OVERVIEW.md](../trust/SECURITY_OVERVIEW.md).

**Q: What is not evaluated?**  
A: Nested groups, issue-level security, per-user effective access and customer-account affiliation. Findings for team-managed projects are indicative only. Drift and baseline analysis are not part of this release.

---

## Data Protection

**Q: How is data encrypted?**  
A: Encryption in transit and at rest is provided by the Atlassian platform. The app does not manage keys. See [FORGE_PLATFORM_DEPENDENCY.md](../trust/FORGE_PLATFORM_DEPENDENCY.md).

**Q: Where is data stored?**  
A: In the customer's Atlassian-hosted Forge storage, in the data-residency location of the host Jira site. FirstTry Solutions has no copy and no access path outside the customer's installation.

**Q: How long is data retained?**  
A: Snapshots, integrity chain entries and the history index have a 90-day time-to-live that is not configurable. Expired records are refused on read before Atlassian physically deletes them (documented up to 48 hours). The deletion-confirmation record is stored for 10 minutes. See [UNINSTALL_DELETION.md](../trust/UNINSTALL_DELETION.md).

**Q: Can the customer delete the data?**  
A: In part. In release 3.0.0 a Jira administrator can use the in-app delete tool (typed DELETE confirmation) to remove the stored evidence snapshots and integrity chain records. The tool does not remove every record the app stores: some operational and derived records can remain even though the tool reports success. A correction is in preparation; it is not released and is not yet verified on a live site. The tool does not issue a signed deletion receipt, and its on-screen result is not proof that no record remains. Release 2.2.0 does not include the delete tool. Evidence packs already downloaded are not affected. See [UNINSTALL_DELETION.md](../trust/UNINSTALL_DELETION.md).

**Q: What happens when the app is uninstalled?**  
A: Atlassian removes the app's storage and keeps soft-deleted copies under its own retention policy, documented as 28 days after uninstall. The app cannot shorten this. See [UNINSTALL_DELETION.md](../trust/UNINSTALL_DELETION.md).

**Q: Does the app use data for AI training or analytics?**  
A: **No**. FirstTry Solutions does not receive the data, and the app has no analytics. See [DATA_CLASSIFICATION_AND_PII.md](../trust/DATA_CLASSIFICATION_AND_PII.md).

---

## Compliance and Standards

**Q: Which frameworks does the documentation map to?**  
A: SOC2, ISO27k and CAIQ v4 (mapping only; no certifications or responses). See [CONTROL_MAPPING_MATRIX.md](CONTROL_MAPPING_MATRIX.md).

**Q: Is there a data processing agreement?**  
A: Yes. See [DATA_PROCESSING_ADDENDUM.md](../trust/DATA_PROCESSING_ADDENDUM.md). The text should be reviewed by qualified legal counsel before reliance.

**Q: How are data subject requests handled?**  
A: A Jira administrator controls the data and can use the in-app delete tool for the evidence snapshots (with the limits stated in Uninstall and Deletion). Requests can also be sent to contact.us@opsiq.solutions. See [PRIVACY_POLICY.md](../trust/PRIVACY_POLICY.md).

**Q: What is the data residency policy?**  
A: Data stays in the data-residency location of the host Jira site; the app does not override it. See [FORGE_PLATFORM_DEPENDENCY.md](../trust/FORGE_PLATFORM_DEPENDENCY.md).

---

## Supply Chain and Dependencies

**Q: Who are the sub-processors?**  
A: FirstTry Solutions engages Atlassian as its sub-processor for the Forge platform on which the app runs (Atlassian Forge Data Processing Addendum, section 1.2(a)); Atlassian's own sub-processors are listed at https://www.atlassian.com/legal/sub-processors (section 1.9). FirstTry Solutions engages no other sub-processor and the app has no egress, which does not mean that Atlassian's processing or international transfers are absent. See [SUBPROCESSORS.md](../trust/SUBPROCESSORS.md).

**Q: How are dependencies checked?**  
A: Dependencies are audited as part of the build process. See [CI_CD_EVIDENCE.md](../operations/CI_CD_EVIDENCE.md).

---

## Security Practices

**Q: How are vulnerabilities reported and handled?**  
A: Privately to contact.us@opsiq.solutions. Response is best effort, normally within 2 business days. See [VULNERABILITY_DISCLOSURE_POLICY.md](../trust/VULNERABILITY_DISCLOSURE_POLICY.md).

**Q: What is the incident response process?**  
A: Severity classification, investigation, fix and communication. See [INCIDENT_RESPONSE_PLAN.md](../operations/INCIDENT_RESPONSE_PLAN.md).

**Q: Can an evidence pack be verified?**  
A: Yes, offline, with `verify.mjs` (Node 18 or later, no network). Verification proves integrity, not authorship; the pack is unsigned. See [EXPORT_SPEC.md](../trust/EXPORT_SPEC.md).

---

## Availability and Support

**Q: What is the uptime SLA?**  
A: **None**. The app depends on Atlassian Forge and Jira Cloud. See [SLA.md](../operations/SLA.md).

**Q: What support is available?**  
A: E-mail to contact.us@opsiq.solutions, best effort, normally within 2 business days. See [SUPPORT_POLICY.md](../operations/SUPPORT_POLICY.md).

**Q: What is the breach notification timeline?**  
A: Without undue delay and within 48 hours of becoming aware, as set out in the [Data Processing Agreement](../trust/DATA_PROCESSING_ADDENDUM.md).

---

## Legal and Contractual

**Q: Which terms apply?**  
A: Customers are bound to the End User Terms for the installed app version when they order, install or enable the app. The Links tab of the Marketplace listing version shows which terms apply. The Terms of Service, the Data Processing Agreement and the other pages in this Trust Center form part of the agreement only where those End User Terms incorporate them. The legal name, legal form, governing law and jurisdiction of the contracting party are stated in the Provider-Specific Terms published with the listing version; until they are, they are not stated in the Trust Center. See [TERMS_OF_SERVICE.md](../trust/TERMS_OF_SERVICE.md).

---

## Threat and Risk

**Q: What are the known threats?**  
A: See [THREAT_MODEL.md](../trust/THREAT_MODEL.md).

**Q: Can the app access other customers' data?**  
A: **No**. Each installation has its own Forge storage, isolated by the Atlassian platform. See [ARCHITECTURE.md](../trust/ARCHITECTURE.md).

---

## Contact

Questions: [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions)
