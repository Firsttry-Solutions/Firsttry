# Data Retention and Deletion

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual

Last updated: 2026-12-05

This short page summarises the topic for release 3.0.0 of the app and points to the authoritative page. The authoritative pages are the [Privacy Policy](PRIVACY_POLICY.md) and [Uninstall and Deletion](UNINSTALL_DELETION.md).

---

> **Verification status for release 3.0.0.** In the deployed release the in-app deletion function can report that deletion is complete while some stored records written by earlier versions remain (a known defect; the correction is not deployed). Do not rely on the in-app confirmation alone. The 90-day automatic expiry described in this document has not been verified for the snapshot records of the deployed release (the reviewed source writes them without a time-to-live); do not rely on automatic expiry. Some records have no expiry at all and are not removed by the in-app deletion: status records (written when any viewer opens the app), first-snapshot metadata, audit-snapshot records and the installation identifier. "All evidence expires after 90 days" is therefore not claimed. Uninstalling the app removes the app's Forge storage under Atlassian's retention policy.


## Retention periods

Snapshots, integrity chain entries and the history index: 90 days (not configurable). Deletion-confirmation record: expires after 10 minutes (enforced by the app; Atlassian removes it physically and asynchronously, documented up to 48 hours).

## Deletion process

A Jira administrator can delete all stored evidence in the app (typed DELETE confirmation; large histories are deleted in stages, oldest first). After uninstall, Atlassian keeps soft-deleted copies under its own retention policy, documented as 28 days; the app cannot shorten this.

## Customer request

Questions or requests can be sent to [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions). Because FirstTry Solutions has no copy of customer evidence, deletion is performed by the customer's Jira administrator in the app.

<!-- BEGIN: GENERATED_FACTS -->
### Retention & Deletion (Generated)

**Retention policy:** fixed_days (90 days)

Release 3.0.0. Stored evidence has a 90-day time-to-live that is not configurable. Expired records are refused on read before Atlassian physically deletes them (documented up to 48 hours). A Jira administrator can delete all stored evidence in the app at any time. After uninstall Atlassian keeps soft-deleted copies under its own retention policy, documented as 28 days. The deletion-confirmation record is stored for 10 minutes.

**How to delete:** A Jira administrator can delete all stored evidence in the app. See the Uninstall and Deletion page. Questions: contact.us@opsiq.solutions
<!-- END: GENERATED_FACTS -->
