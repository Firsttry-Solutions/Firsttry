# Privacy

**Version**: 4.4.2  
**Owner**: FirstTry  
**Last Updated**: 2026-12-03  
**Review Cycle**: On change  
**Doc ID**: FT-TRUST-004  

---

This page describes what the FirstTry Evidence app for Jira and FirstTry's support correspondence do with personal data. It is a factual description, not a contract and not a legal privacy notice. It has not been reviewed by a lawyer and makes no claim of legal compliance.

## Released version 2.2.0 (currently distributed on the Atlassian Marketplace)

What is declared. The app's published Forge manifest for 2.2.0 declares one Jira administration page, no Jira permissions (scopes), no app storage, no external network access and no remote services. We confirmed these declarations with Atlassian's record of the released version.

What was observed. On 3 December 2026 the administration page on one Jira site (an installation controlled by FirstTry) showed only the app title and the text "Hello, world!". It showed no evidence collection, permission analysis, snapshot history or export interface. We have not observed what the page does on other installations.

What is not verified. We do not have the source code of the released backend function, so we have not reviewed what it does with the request it receives or what it writes to logs. Declared capabilities limit what the app can do through Forge's APIs, but we do not infer from them that no personal data is ever handled. Statements about 2.2.0 should be read as declarations and limited observations, not as verified facts about runtime behaviour.

## Vendor-accessible Forge diagnostics (applies to any app version)

Atlassian provides app developers with access to the logs of the app's installations through the Forge developer console. Atlassian documents that logs are enabled by default when an app is installed and that a site administrator can disable log access. Atlassian documents that logs are available for the past 30 days (Atlassian, "View app logs", developer.atlassian.com/platform/forge/view-app-logs/). Atlassian also documents that logs may contain customer or personal data depending on what an app writes (Atlassian, "Logging guidelines for app developers", developer.atlassian.com/platform/forge/logging-guidelines/). Logs of every installation of the app that has not disabled access are therefore visible to the people who hold developer access to the app. We have not audited what the released version writes to logs.

## Proposed upgrade (not yet released; needs administrator approval of new permissions)

The proposed upgrade would add an evidence dashboard and administration page. If released as proposed:

- It would use read:jira-work to read project, permission-scheme and role configuration, and read:jira-user to enumerate user accounts, and storage:app to keep its records in Atlassian-hosted Forge storage on your site. See Upgrading to the next version for what each is used for.
- Stored snapshots are designed to hold counts, group names, role names and project keys, not display names, email addresses or account IDs. The access review reads display names and email addresses from Jira in memory while it runs. This has been tested on test data and one staging session; we cannot say that every installation or every earlier build behaves identically, and earlier builds of the app may have stored account IDs.
- It declares no external network access, so exports and snapshots are not sent to FirstTry. Exports are files the requesting administrator downloads.
- Logs written by the upgrade are intended to hold markers, counts and snapshot identifiers. One staging session was checked and contained no email address or account ID; that does not establish that no such data is ever logged.

## Support correspondence (separate from the app)

If you email contact.us@opsiq.solutions, FirstTry receives the content of your message and your email address, and any attachments you send. This is handled by FirstTry's email service, separately from anything the app does inside your Jira site. Please do not send credentials, Jira exports or personal data. We state no retention period for correspondence on this page.

## Retention and deletion

The app does not delete snapshots, and the proposed upgrade sets no expiry on them. See Uninstall and Data Handling for the storage lifecycle. Atlassian-hosted storage is removed under Atlassian's documented lifecycle after uninstall. We state no retention period and do not offer a customer-facing deletion function.

## What this page does not claim

This documentation does not state that the app is certified, compliant or cloud fortified, that data is automatically deleted, that the app handles no PII, that there are no subprocessors, or that anything is guaranteed. This page also makes no statement about data residency, legal obligations or a data processing agreement.

## Contact

Contact channel being set up. Until it is verified as monitored, correspondence goes to contact.us@opsiq.solutions. No reply time is promised.
