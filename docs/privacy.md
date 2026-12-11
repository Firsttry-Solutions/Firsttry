# Privacy Policy

**App**: FirstTry - Audit Evidence Snapshot for Jira (Atlassian Forge app, Jira Cloud)  
**Applies to**: release 3.0.0  
**Last updated**: 2026-12-11  
**Contact**: contact.us@opsiq.solutions (privacy, data requests, support and security reports)

The HTML version of this policy is [privacy.html](privacy.html). Both versions say the same.

---

## What the app accesses

While a Jira administrator runs a collection (selects **Refresh now**), the app reads, read-only, through Atlassian Forge APIs:

- Projects, project roles, groups and permission schemes (scope `read:jira-work`).
- The Jira user list and group membership, including account ID, display name, e-mail address and account type, to count and classify accounts (scope `read:jira-user`).

The app does not read issue descriptions, comments, attachments or work logs, and it has no Jira write permission.

## Personal data

The statement that the app handles no personal data is not made. User attributes are read in memory during a collection. Whether account identifiers are retained in stored snapshots has not been verified for release 3.0.0, so stored evidence must not be treated as free of personal data. Project, group and role names are defined by you and can contain personal information if you have named them after a person; the app cannot detect this.

## Where data is processed and stored

Data is processed and stored in Atlassian Forge app storage (scope `storage:app`) that is part of your own installation of the app. The app declares no external network permission and no remote endpoint, and it uses no analytics or third-party service. FirstTry Solutions does not receive a copy of your evidence. Storage, encryption, tenant isolation and data location are provided by Atlassian; the app does not control them.

## Sharing

The app does not send your data to FirstTry Solutions or to any third party. Atlassian operates the platform on which the app runs; see [Subprocessors](subprocessors.md).

## Retention, export and deletion

- **Retention**: do not rely on automatic expiry of stored records. Expiry of stored snapshot records has not been verified for release 3.0.0.
- **Export**: a Jira administrator can export the stored evidence as an evidence pack (a ZIP of JSON, CSV and PDF files). The pack is unsigned. A pack you download is a file you hold; delete it separately if you need to.
- **Deletion in the app**: a Jira administrator can start a deletion of stored evidence in the app. Known limit in 3.0.0: in-app deletion does not remove every stored record and can still report completion (status records and an installation identifier remain). This was reproduced in a synthetic test only; behaviour on a customer site has not been observed or confirmed. Do not rely on it for full erasure. A fix is in preparation; no date is given.
- **Uninstalling**: when the app is uninstalled, Atlassian removes the app's Forge storage. Soft-deleted copies and backups that Atlassian keeps follow Atlassian's own retention policy, which FirstTry Solutions cannot shorten or verify.

## Security

The app relies on the security of the Atlassian Forge platform. It holds no certification under any scheme, and no independent audit or penetration test is claimed. See [Security](security.md).

## Your rights

Depending on where you are, you may have rights over personal data, including access, correction, deletion and portability. For requests about data held in your own installation, use the export and deletion functions described above, and contact us if you need help. Atlassian's own terms and data processing documentation apply to the platform.

## Changes

This policy can be updated. The "Last updated" date shows the latest revision.
