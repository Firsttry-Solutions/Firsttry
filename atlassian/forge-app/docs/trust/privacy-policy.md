# Privacy Policy

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual

Last updated: 2026-12-05

This short page summarises the topic for release 3.0.0 of the app and points to the authoritative page. The authoritative page is the [Privacy Policy](PRIVACY_POLICY.md).

---

> **Verification status for release 3.0.0.** In the deployed release the in-app deletion function can report that deletion is complete while some stored records written by earlier versions remain (a known defect; the correction is not deployed). Do not rely on the in-app confirmation alone. The 90-day automatic expiry described in this document has not been verified for the snapshot records of the deployed release (the reviewed source writes them without a time-to-live); do not rely on automatic expiry. Some records have no expiry at all and are not removed by the in-app deletion: status records (written when any viewer opens the app), first-snapshot metadata, audit-snapshot records and the installation identifier. "All evidence expires after 90 days" is therefore not claimed. Uninstalling the app removes the app's Forge storage under Atlassian's retention policy.


## Data we access

During an evidence collection that a Jira administrator starts, the app reads the Jira user list (account ID, display name, e-mail address, account type) in memory, and reads projects, project roles, groups and permission schemes. Account IDs, names and e-mail addresses are not stored, not logged and not exported.

## Why we access it

To count and classify accounts and to produce access-governance evidence for the Jira administrators of the customer that installed the app.

## Data retention

Stored evidence has a 90-day time-to-live that is not configurable. Expired records are refused on read before Atlassian physically deletes them.

## Data deletion

A Jira administrator can delete all stored evidence in the app. See [Uninstall and Deletion](UNINSTALL_DELETION.md).

## Contact

Questions: [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions)

<!-- BEGIN: GENERATED_FACTS -->
### Contacts (Generated)

**Privacy inquiries:** contact.us@opsiq.solutions
**General support:** contact.us@opsiq.solutions

For data access, correction, or deletion requests, contact contact.us@opsiq.solutions.
<!-- END: GENERATED_FACTS -->
