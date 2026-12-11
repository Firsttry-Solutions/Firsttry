# Uninstall and Data Deletion

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-015  

This document describes release 3.0.0, which was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

> **Verification status for release 3.0.0.** In the deployed release the in-app deletion function can report that deletion is complete while some stored records written by earlier versions remain (a known defect; the correction is not deployed). Do not rely on the in-app confirmation alone. The 90-day automatic expiry described below has not been verified for the snapshot records of the deployed release (the reviewed source writes them without a time-to-live); do not rely on automatic expiry. Some records have no expiry at all and are not removed by the in-app deletion: status records (written when any viewer opens the app), first-snapshot metadata, audit-snapshot records and the installation identifier. "All evidence expires after 90 days" is therefore not claimed. Uninstalling the app removes the app's Forge storage under Atlassian's retention policy.


## Deleting stored evidence in the app

A Jira administrator can delete all evidence that the app has stored:

1. Open the app as a Jira administrator.
2. Review the stored evidence that the deletion will cover.
3. Type DELETE to confirm.

Large histories are deleted in stages, oldest first. The deletion is bound to the administrator who requested it by a confirmation record that is stored for 10 minutes and holds only a one-way hash (see [Data Classification and PII](DATA_CLASSIFICATION_AND_PII.md)).

Evidence packs that were already downloaded are not affected. They are files held by the customer, who should delete them separately if needed.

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
