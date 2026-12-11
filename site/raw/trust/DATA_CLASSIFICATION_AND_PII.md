# Data Classification and PII

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-010  

This document describes release 3.0.0, which was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

---

> **Verification status for release 3.0.0.** In the deployed release the in-app deletion function can report that deletion is complete while some stored records written by earlier versions remain (a known defect; the correction is not deployed). Do not rely on the in-app confirmation alone. The 90-day automatic expiry described below has not been verified for the snapshot records of the deployed release (the reviewed source writes them without a time-to-live); do not rely on automatic expiry. Some records have no expiry at all and are not removed by the in-app deletion: status records (written when any viewer opens the app), first-snapshot metadata, audit-snapshot records and the installation identifier. "All evidence expires after 90 days" is therefore not claimed. Uninstalling the app removes the app's Forge storage under Atlassian's retention policy.


## Personal data statement

We minimize personal data; Jira may contain personal data; we avoid issue content storage; what is stored is schema-defined.

The statement "the app handles no personal data" would be inaccurate, so we do not make it. Personal data is handled in two ways:

1. **Read in memory only.** During an evidence collection that a Jira administrator starts ("Refresh now"), the app reads the Jira user list: account ID, display name, e-mail address and account type. These values are used to count and classify accounts. They are not stored, not logged and not exported.
2. **Pseudonymous deletion-confirmation record.** A record holding a SHA-256 hash of a random token combined with the administrator's account ID is stored for 10 minutes. It never contains the raw account ID. It is pseudonymous personal data and is not claimed to be anonymous.

Names of projects, groups and roles are stored in snapshots. These are business configuration values, but a customer can name them after a person.

---

## Data classification

| Data class | Examples | Where it exists | Stored | Sensitivity |
|------------|----------|-----------------|--------|-------------|
| Jira user attributes | Account ID, display name, e-mail address, account type | Memory during a collection | No | High |
| Pseudonymous binding | SHA-256 of random token plus administrator account ID | Forge KVS, 10-minute time-to-live | Yes, 10 minutes | Medium |
| Governance evidence | Counts by account type, project keys and names, group and role names, findings | Forge KVS, 90-day time-to-live | Yes, 90 days | Medium |
| Integrity data | SHA-256 hash chain entries, history index (maximum 100 entries), export history | Forge KVS, 90-day time-to-live | Yes, 90 days | Low |
| Deletion job progress | Progress of an administrator-started deletion | Forge KVS | Yes | Low |
| Coordination lease | Random holder identifier, timestamps, purpose (no evidence, no personal data) | Forge Custom Entity Store | Short-lived | Low |

Evidence is stored in the customer's own installation of the app, in the data-residency location of the host Jira site. FirstTry Solutions has no copy.

---

## Evidence pack content

The evidence pack (ZIP) contains report.pdf, evidence.json, findings.csv, project_access.csv, group_project_access.csv, manifest.json, README.txt and verify.mjs. It contains no account IDs, names or e-mail addresses. Packs that a customer has already downloaded are files under the customer's control and are not changed when stored evidence is deleted.

---

## No redaction mode needed

Because the 3.0.0 collector does not write account IDs, names or e-mail addresses (records written by earlier versions have not been inspected), the app has no redaction mode and needs none.

---

## Use of data

Data is used only to produce evidence for the Jira administrators of the customer that installed the app. FirstTry Solutions does not receive the data, so it is not used for advertising, profiling, analytics or model training.

---

## Deletion

- A Jira administrator can review and delete all stored evidence in the app by typing DELETE. Large histories are deleted in stages, oldest first.
- Stored evidence expires 90 days after it is written. Expired records are refused on read before the platform physically removes them. Atlassian documents that it removes expired time-to-live data asynchronously, up to 48 hours.
- After uninstall, Atlassian keeps soft-deleted copies and backups under its own retention policy, documented as 28 days. The app cannot shorten this.

See [Uninstall and Deletion](UNINSTALL_DELETION.md).

---

## Roles

The customer is the controller of the personal data in its Jira site. FirstTry Solutions acts as a processor (service provider) for the customer. See the [Data Processing Agreement](DATA_PROCESSING_ADDENDUM.md).

---

## Contact

For questions about personal data or to make a data request: [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions)

---

## References

- [Privacy Policy](PRIVACY_POLICY.md)
- [Data Flow](DATA_FLOW.md)
- [Uninstall and Deletion](UNINSTALL_DELETION.md)
- [Data Processing Agreement](DATA_PROCESSING_ADDENDUM.md)
