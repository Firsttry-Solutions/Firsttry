# Privacy Policy

**Version**: 5.0.0  
**Owner**: FirstTry Solutions  
**Last Updated**: 2026-12-05  
**Review Cycle**: Annual
**Doc ID**: FT-TRUST-004  

**Effective date**: 2026-12-05

---

> **Verification status for release 3.0.0.** In the deployed release the in-app deletion function can report that deletion is complete while some stored records written by earlier versions remain (a known defect; the correction is not deployed). Do not rely on the in-app confirmation alone. The 90-day automatic expiry described in this document has not been verified for the snapshot records of the deployed release (the reviewed source writes them without a time-to-live); do not rely on automatic expiry. Some records have no expiry at all and are not removed by the in-app deletion: status records (written when any viewer opens the app), first-snapshot metadata, audit-snapshot records and the installation identifier. "All evidence expires after 90 days" is therefore not claimed. Uninstalling the app removes the app's Forge storage under Atlassian's retention policy.


## 1. Scope and release covered

This policy describes how the Atlassian Forge app "FirstTry: Audit Evidence for Jira" (app key `com.firsttry.audit-evidence-jira`, Atlassian Marketplace listing 3096130889) handles personal data. The app is published by Arnab Poddar, an individual trading under the unregistered personal trading name FirstTry Solutions (Atlassian Marketplace vendor ID 971245818). FirstTry Solutions is not a separate legal entity.

This policy describes **release 3.0.0**. Release 3.0.0 was published on the Atlassian Marketplace on 2026-12-05. Installations of release 2.2.0, which requested no scopes, receive release 3.0.0 only after a Jira administrator approves its new permissions (read:jira-user, read:jira-work and storage:app).

When a customer installs the app, the customer controls the Jira site and the data in it. FirstTry Solutions acts as a processor (service provider) for the customer. The [Data Processing Agreement](DATA_PROCESSING_ADDENDUM.md) sets out the terms for that processing and applies to a customer when the End User Terms for the installed app version incorporate it; see "When this DPA applies" on that page.

---

## 2. What the app does

The app lets a Jira administrator collect an access-governance evidence snapshot of their Jira site. An evidence collection is started by a Jira administrator selecting "Refresh now". Opening the app as any viewer also stores a small status record. The app runs entirely on Atlassian's Forge platform. It has no remote endpoints, calls no third-party services, uses no analytics, and has no web triggers and no scheduled triggers.

---

## 3. Personal data accessed in memory

During an evidence collection that a Jira administrator starts, the app reads the Jira user list through the Jira API. For each account it reads the account ID, display name, e-mail address and account type. It uses this only to count and classify accounts (for example by account type) while the collection runs.

These values are held in memory for the duration of the collection. They are **not stored, not logged and not exported**. The evidence pack contains no account IDs, names or e-mail addresses, and the hosted logs contain none.

The app also reads projects, project roles, groups and permission schemes. Unlike Jira user names, e-mail addresses and account IDs, project keys and names and group and role names are stored in snapshots for 90 days and can appear in the evidence pack. They are names that the customer defines, not read from user profiles, but they can contain personal information if the customer has named a project, group or role after a person or included a person's name. The app cannot detect this.

---

## 4. What is stored

The following is stored in Forge key-value storage (KVS) in the customer's own installation of the app:

| Stored item | Content |
|-------------|---------|
| Snapshot | Counts of accounts by account type, project keys and names, group and role names, and findings |
| Integrity chain entries | Tamper-evident SHA-256 hash chain entries that register each snapshot |
| History index | An index of snapshots (at most 100 entries) |
| Export history | A record of evidence-pack exports |
| Deletion job progress | Progress of a deletion that an administrator started |
| Coordination lease | A short-lived lock record (a random holder identifier, timestamps and the purpose) in the app's Custom Entity Store that prevents two collections or deletions from running at once. It holds no evidence and no personal data |
| Deletion-confirmation record | See section 6 |

Snapshots, integrity chain entries and the history index carry a 90-day time-to-live. The 90-day period is not configurable.

### What is not stored

- Account IDs, display names and e-mail addresses of Jira users. The deletion-confirmation record in section 6 is derived from an administrator's account ID but does not contain it.
- Jira issue content, comments or attachments
- Passwords, API tokens or other credentials or secrets. The only token-related value stored is the one-way hash in the deletion-confirmation record (section 6); the random token itself is held only by the administrator's browser session and is not stored.

---

## 5. Retention

Stored evidence expires 90 days after it is written. The app refuses to read an expired record even before the platform has physically removed it. Atlassian removes expired time-to-live data asynchronously; Atlassian documents this as taking up to 48 hours.

---

## 6. Deletion-confirmation record

Before stored evidence is deleted, the app asks the administrator to confirm. To bind the confirmation to the administrator who asked for it, the app stores for 10 minutes a record that holds a SHA-256 hash of a random token combined with the administrator's account ID. This is a one-way, pseudonymous binding. The raw account ID and the token itself are never stored. The record is replaced when it is used. It expires 10 minutes after it is issued: the app checks the expiry time itself and refuses an expired or used record. Atlassian removes expired records asynchronously, documented as taking up to 48 hours, so a record can remain physically present after it has expired. In our staging test, a record was still present 10 minutes and 18 seconds after it was issued.

This record is pseudonymous personal data. It is **not claimed to be anonymous**. The logs contain only an 8-character hexadecimal prefix of it as a reference.

---

## 7. Deleting data

- **By a Jira administrator.** A Jira administrator can review and delete all stored evidence in the app by typing DELETE to confirm. Large histories are deleted in stages, oldest first.
- **Evidence packs already downloaded** are not affected by deletion in the app. They are files held by the customer.
- **On uninstall.** When the app is uninstalled, Atlassian removes the app's storage. Atlassian keeps soft-deleted copies and backups under its own retention policy, documented as 28 days after uninstall (Atlassian's SOC 2 report describes the policy). The app cannot shorten this period. A customer that wants evidence removed sooner should delete it in the app before uninstalling.

See [Uninstall and Deletion](UNINSTALL_DELETION.md).

---

## 8. Logging

The hosted logs of the app do not contain account IDs, names or e-mail addresses. A deletion-confirmation record appears in logs only as an 8-character hexadecimal prefix reference.

---

## 9. Where data is located

Data stays in the customer's Atlassian-hosted Forge storage, in the data-residency location of the host Jira site. FirstTry Solutions has no copy of the data and no access path to it outside the customer's own installation.

---

## 10. Sub-processors and sharing

FirstTry Solutions engages Atlassian as its sub-processor for the Atlassian Forge platform (Forge runtime and Forge storage) on which the app runs. Where Atlassian processes personal data on FirstTry Solutions' behalf in doing so, Atlassian acts as a processor or sub-processor under section 1.2(a) of the Atlassian Forge Data Processing Addendum, and Atlassian's own sub-processors are listed by Atlassian at https://www.atlassian.com/legal/sub-processors. FirstTry Solutions does not engage any other sub-processor and has not selected any other external service to process this data. The Forge Data Processing Addendum is between FirstTry Solutions and Atlassian; your own agreements with Atlassian for Jira Cloud are separate. See [Subprocessors](SUBPROCESSORS.md) and the [Data Processing Agreement](DATA_PROCESSING_ADDENDUM.md), which also sets out how customers are told of changes and can object.

The app has no egress, but that does not mean that no international transfer takes place: Atlassian and its sub-processors may process personal data in other countries under Atlassian's transfer safeguards, which are described in section 14 of the Data Processing Agreement.

The app does not send data to any service outside Atlassian's platform. Because FirstTry Solutions does not receive the data, it is not used for advertising, profiling, analytics or model training, and it is not sold.

---

## 11. Who can see evidence

Evidence collection, export and deletion are restricted to Jira administrators. The evidence summary shown on the dashboard is intended for Jira administrators.

Collection, export and deletion are checked on the server with the Jira global ADMINISTER permission of the invoking user on every call. If the check fails or returns an error, the action is denied.

---

## 12. Data subject requests

Most data is held in the customer's Atlassian-hosted storage under the customer's control, and a Jira administrator can delete it in the app. A person who wants to exercise a right of access, correction, deletion or objection should contact the Jira administrator of the organisation that uses the app, because that organisation is the controller.

A person may also send a request to contact.us@opsiq.solutions. FirstTry Solutions will respond and, where the request concerns data in a customer's installation, will direct it to the customer and assist the customer as described in the [Data Processing Agreement](DATA_PROCESSING_ADDENDUM.md).

---

## 13. Changes to this policy

When this policy changes, this page is updated with a new version number and effective date.

---

## 14. Contact

Privacy questions and data subject requests: [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions)

---

## References

- [Data Processing Agreement](DATA_PROCESSING_ADDENDUM.md)
- [Data Classification and PII](DATA_CLASSIFICATION_AND_PII.md)
- [Data Flow](DATA_FLOW.md)
- [Uninstall and Deletion](UNINSTALL_DELETION.md)
- [Subprocessors](SUBPROCESSORS.md)
- [Security Overview](SECURITY_OVERVIEW.md)
