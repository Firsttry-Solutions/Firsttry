# Uninstall and Data Deletion

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-09  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-015  

This document describes release 3.0.0, which was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

## Deleting stored evidence in the app

**Correction notice (2026-12-09).** Earlier versions of this page said that a Jira administrator can delete all evidence that the app has stored. That overstated what release 3.0.0 does. The limits are stated below.

In release 3.0.0 a Jira administrator can use the in-app delete tool to remove the stored evidence snapshots and their integrity chain records:

1. Open the app as a Jira administrator.
2. Review the stored evidence that the deletion will cover.
3. Type DELETE to confirm.

Large histories are deleted in stages, oldest first. The deletion is bound to the administrator who requested it by a confirmation record that is stored for 10 minutes and holds only a one-way hash (see [Data Classification and PII](DATA_CLASSIFICATION_AND_PII.md)).

Evidence packs that were already downloaded are not affected. They are files held by the customer, who should delete them separately if needed.

**What the delete tool does not cover.** In release 3.0.0 the delete tool does not remove every record the app stores: some operational and derived records (for example status snapshots, trust snapshot records, the installation identifier and first-snapshot metadata) can remain even though the tool reports success. A correction is in preparation; it is not released and is not yet verified on a live site. The tool does not issue a signed deletion receipt, and its on-screen result is not proof that no record remains. Release 2.2.0 does not collect audit evidence and does not include the delete tool. Atlassian removes the app's storage when the app is uninstalled (see below).

---

## Automatic expiry

Stored snapshots, integrity chain entries and the history index carry a 90-day time-to-live that is not configurable. The app refuses to read an expired record even before the platform has physically removed it. Atlassian removes expired time-to-live data asynchronously; Atlassian documents up to 48 hours.

---

## Uninstalling the app

1. Log in to Jira as a Jira administrator.
2. Go to Apps and then Manage apps.
3. Select the app and choose Uninstall.

When the app is uninstalled, Atlassian removes the app's storage. Atlassian keeps soft-deleted copies and backups under its own retention policy. Atlassian documents 28 days after uninstall in its Forge storage documentation, and Atlassian's SOC 2 report describes the policy. The app cannot shorten this period, and FirstTry Solutions has no copy of the data to delete.

A customer that wants evidence removed sooner than the uninstall retention period should delete it in the app first, then uninstall.

---

## What FirstTry Solutions can and cannot verify

- FirstTry Solutions has no copy of customer evidence and no access path to it outside the customer's own installation.
- Deletion of soft-deleted copies and backups is performed by Atlassian. FirstTry Solutions cannot verify it independently.

---

## Requests

For privacy or deletion questions: [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions)

---

## References

- [Privacy Policy](PRIVACY_POLICY.md)
- [Data Flow](DATA_FLOW.md)
- [Data Processing Agreement](DATA_PROCESSING_ADDENDUM.md)
- [Forge Platform Dependency](FORGE_PLATFORM_DEPENDENCY.md)
