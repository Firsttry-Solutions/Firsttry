# Uninstall and Data Deletion

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-015  

This document describes release 3.0.0, which was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

## Deleting stored evidence in the app

A Jira administrator can start a staged deletion of stored evidence from the gadget; deletion does not remove every stored record (see Uninstall and Data Handling):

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

## What the app does about deletion

- Deletion by the app is available from version 3.0.0 as an administrator-started, staged function. It is bounded by the deletion registry, the deletion receipt and the disclosed exceptions. In earlier app versions (including 3.0.0), the delete function did not remove some legacy storage families, and its status could read as deleted while those records remained. The deletion receipt lists any families that remain; do not treat a deletion status as complete deletion unless the receipt lists none. A corrected deletion function exists in development builds only: it is not part of any released version and has not been checked on a live Jira site. Until a released version includes it, treat deletion as partial.
- Data in Forge hosted storage persists until it is deleted by the app or removed under Atlassian's documented lifecycle, described below.
