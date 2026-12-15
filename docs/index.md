---
title: FirstTry Documentation
permalink: /
---

> **Source of truth**  
> This document mirrors the content used for Atlassian Marketplace review.  
> Any functional claims are constrained by the app manifest, scopes, and runtime behavior.

# FirstTry - Audit Evidence Snapshot for Jira

**Marketplace Version**: 3.0.0 (deployed release)  
**Marketplace App ID**: `21f0bae2-05f4-49ab-96a6-cc4f245bde86`  
**Platform**: Jira Cloud (Atlassian Forge)

---

## Which release these pages describe

These pages describe the deployed Marketplace release **3.0.0**. Pages in this folder that carry a phase number, a delivery, completion, verification or summary report, a marketplace kit or listing draft, or a proof or audit report are historical engineering records of earlier development lines (including the 2.14.0 line). They may not describe the deployed release, and statements in them about immutable or append-only records, scheduled snapshots, retention periods, data-residency selection, backups, support tiers, response times and certifications must not be relied on. The customer-facing documents are listed under Documentation below.

---

## What This App Does

A Jira dashboard gadget and an administration page (Jira settings, Apps, **FirstTry Evidence**) that share one user interface. A Jira administrator selects **Refresh now** to collect an access evidence snapshot of the Jira site. The app reads the Jira user list, group membership and projects (scopes `read:jira-user` and `read:jira-work`) and stores the resulting snapshot records in Atlassian Forge app storage (scope `storage:app`). A Jira administrator can export the stored evidence and can start a deletion of stored evidence in the app.

### What This App Does NOT Do

- No Jira write operations: the app declares no Jira write scope.
- No external network permissions and no remote endpoints are declared, so the app is not permitted to call hosts outside Atlassian.
- No scheduled triggers and no web triggers: an evidence collection is started only when a Jira administrator selects Refresh now (opening the app as any viewer also stores a small status record).
- No determination of whether a Jira site is compliant with any standard.
- No signed or notarised export. Hashes in an export are content digests; verification shows integrity of the files, not who produced them.

### Known limitations of release 3.0.0

- Deletion: the in-app deletion function can report that deletion is complete while some stored records written by earlier versions remain. A correction exists but is not deployed. Do not rely on the in-app confirmation alone; uninstalling the app removes the app's Forge storage under Atlassian's retention policy.
- Retention: no automatic expiry of stored snapshot records has been verified for release 3.0.0. Do not rely on one.
- Integrity chain: that every snapshot is registered in the app's SHA-256 hash chain has not been verified for release 3.0.0. The chain is not protection against deletion or alteration by an administrator or by Atlassian.
- Personal data: the app reads Jira user attributes in memory during a collection. It does not claim to handle no personal data. See the privacy policy.

---

## Installation

1. Install from Atlassian Marketplace. Installing, and approving the app's permissions, requires the Jira site administrator role.
2. Open **FirstTry Evidence** under Jira settings, Apps, or add the "FirstTry: Audit Evidence for Jira" gadget to a Jira dashboard.
3. As a Jira administrator, select **Refresh now**.

---

## Support

**Support Email**: `contact@firsttry.run`

**Response Time**: Best-effort acknowledgement; the target is two business days and is not a guarantee. See [Support](/Firsttry/support/).

See [Support](/Firsttry/support/) for details on how to submit support requests.

---

## Documentation

- [Privacy Policy](/Firsttry/privacy/) - Data handling, storage, and privacy practices
- [Security](/Firsttry/security/) - Security posture and vulnerability reporting
- [Support](/Firsttry/support/) - Support contact and request guidelines
- [Subprocessors](/Firsttry/subprocessors/) - Atlassian Forge platform
- [Terms of Service](/Firsttry/terms/) - Subscription terms and conditions
- [Changelog](/Firsttry/changelog/) - Release history

---

## Version Information

- **Marketplace Version**: 3.0.0. The repository source tree on its main branch is a development line (package version 2.14.0) and its manifest differs from the deployed release; where the two differ, these pages follow the deployed release. See [Versioning](/Firsttry/versioning/).
- **Marketplace App ID**: `21f0bae2-05f4-49ab-96a6-cc4f245bde86`.

---

## License

Proprietary. Licensed to customers via Atlassian Marketplace subscription.

---

**Maintained by**: FirstTry Solutions  
**Last Updated**: 2026-12-11
