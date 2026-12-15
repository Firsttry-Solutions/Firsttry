# Data Retention and Deletion

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual

Last updated: 2026-12-05

This short page summarises the topic for release 3.0.0 of the app and points to the authoritative page. The authoritative pages are the [Privacy Policy](PRIVACY_POLICY.md) and [Uninstall and Deletion](UNINSTALL_DELETION.md).

---

## Retention periods

Snapshots, integrity chain entries and the history index: 90 days (not configurable). Deletion-confirmation record: expires after 10 minutes (enforced by the app; Atlassian removes it physically and asynchronously, documented up to 48 hours).

## Deletion process

A Jira administrator can start a staged deletion of stored evidence from the gadget; deletion does not remove every stored record (see Uninstall and Data Handling) stored evidence in the app (typed DELETE confirmation; large histories are deleted in stages, oldest first). After uninstall, Atlassian keeps soft-deleted copies under its own retention policy, documented as 28 days; the app cannot shorten this.

## Customer request

Questions or requests can be sent to [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions). Because FirstTry Solutions has no copy of customer evidence, deletion is performed by the customer's Jira administrator in the app.

<!-- BEGIN: GENERATED_FACTS -->
### Retention & Deletion (Generated)

**Retention policy:** fixed_days

Release 3.0.0. Stored evidence has a 90-day time-to-live that is not configurable. Expired records are refused on read before Atlassian physically deletes them (documented up to 48 hours). A Jira administrator can start a staged deletion of stored evidence from the gadget; deletion does not remove every stored record (see Uninstall and Data Handling). After uninstall Atlassian keeps soft-deleted copies under its own retention policy, documented as 28 days. The deletion-confirmation record is stored for 10 minutes.

**Deletion SLA:** We do not publish a fixed deletion SLA in calendar days. Upon receiving a deletion request via contact.us@opsiq.solutions, we will confirm completion per request (typically within a few business days).

**How to request deletion:**
1. Email contact.us@opsiq.solutions with subject "Data Deletion Request"
2. Include your Atlassian site URL and app installation details
3. We will confirm deletion and provide evidence upon completion
<!-- END: GENERATED_FACTS -->
