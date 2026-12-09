# Customer Responsibilities

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-09  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-013  

This document describes release 3.0.0, which was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

## Overview

Responsibility for the secure use of the app is shared between Atlassian (the platform provider; see [Forge Platform Dependency](FORGE_PLATFORM_DEPENDENCY.md)), FirstTry Solutions (the app provider; see [Security](SECURITY_OVERVIEW.md)) and the customer (this document).

---

## 1. Jira site configuration and data residency

- Choose the data-residency location of your Jira site. The app keeps its data in your installation's Forge storage, in the data-residency location of the host Jira site, and has no override.
- Protect Jira administrator accounts, for example with multi-factor authentication.

## 2. Who is a Jira administrator

Collection, export and deletion are restricted to Jira administrators (the Jira global ADMINISTER permission). Grant that permission only to people who should be able to collect, export or delete evidence. The evidence summary shown on the dashboard is intended for Jira administrators.

## 3. Jira permission configuration

The app reports on Jira permission configuration; it does not change it. Defining and maintaining permission schemes, groups and roles is your responsibility. Act on findings through your own change process.

## 4. Understanding what is evaluated

Nested groups, issue-level security, per-user effective access and customer-account affiliation are not evaluated. Findings for team-managed projects are indicative only. Drift and baseline analysis are not part of this release. Do not treat the evidence as a complete statement of who can access what.

## 5. Evidence packs you download

Store downloaded evidence packs securely and share them only with authorised parties. Delete them when your retention period ends. Deleting stored evidence in the app does not change packs you have already downloaded. Verify a pack offline with `verify.mjs`; verification proves integrity, not authorship.

## 6. Retention

Stored evidence expires after 90 days and the period is not configurable. Download an evidence pack before expiry if you need to keep the evidence longer.

## 7. Deleting data and uninstalling

In release 3.0.0 a Jira administrator can use the in-app delete tool to remove the stored evidence snapshots and integrity chain records; the tool does not remove every record the app stores (see Uninstall and Deletion). Delete before uninstalling if you want evidence removed sooner than Atlassian's retention of soft-deleted copies after uninstall, documented as 28 days. See [Uninstall and Deletion](UNINSTALL_DELETION.md).

## 8. Your role as controller

You are the controller of the personal data in your Jira site (or a processor for your own customers). Provide information to your users as the law requires and respond to data subject requests. The [Data Processing Agreement](DATA_PROCESSING_ADDENDUM.md) forms part of the terms between you and FirstTry Solutions when the End User Terms for your installed app version incorporate it; see "When this DPA applies" on that page.

## 9. Sub-processor awareness

Review Atlassian's published list of sub-processors at atlassian.com/legal/sub-processors and the [Subprocessors](SUBPROCESSORS.md) page. Where the Data Processing Agreement applies to you, you authorise Atlassian as FirstTry Solutions' sub-processor on the terms in section 9 of that agreement, and you can object to a change in writing as set out there. Concerns about Atlassian's handling of your Jira Cloud data go to Atlassian.

## 10. Compliance decisions

The app provides evidence and documentation. You are responsible for your own compliance decisions and for consulting your legal and compliance advisers. The app is NOT certified for any framework.

## 11. Support and reporting

Use the support channel in [Support](../operations/SUPPORT_POLICY.md). Do not send evidence packs, account data or secrets in support requests. Report security issues as described in [Security](SECURITY_OVERVIEW.md).

## 12. Documentation review

Read the relevant documentation, including the [Threat Model](THREAT_MODEL.md), and confirm that the app's capabilities meet your needs before you rely on it.

---

## Summary: shared responsibility

| Area | Atlassian | FirstTry Solutions | Customer |
|------|-----------|--------------------|----------|
| Data residency | Provides locations | Keeps data in the installation's storage | Selects the site's location |
| Administrator access | Provides Jira permissions | Enforces Jira ADMINISTER on the server | Decides who is an administrator |
| Infrastructure and availability | Provides Forge and Jira Cloud | Depends on them | Plans for outages |
| Evidence packs | Provides storage | Builds packs with an offline verifier | Secures and retains downloaded packs |
| Data deletion | Removes expired and uninstalled data; retains soft-deleted copies | Provides an in-app delete tool with the limits described in Uninstall and Deletion | Initiates deletion or uninstall |
| Compliance | General guidance | Evidence and documentation | Compliance decisions |

---

## References

- [Forge Platform Dependency](FORGE_PLATFORM_DEPENDENCY.md)
- [Security](SECURITY_OVERVIEW.md)
- [Threat Model](THREAT_MODEL.md)
- [Incident Response Plan](../operations/INCIDENT_RESPONSE_PLAN.md)
