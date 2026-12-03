# Privacy

This page describes what the FirstTry Evidence app for Jira does with personal data. It is a factual description of the software, not a legal privacy notice, and it is not a data processing agreement.

## Currently released version (2.2.0)

- The released app adds one Jira administration page.
- It declares no Jira permissions (scopes), so it cannot read Jira projects, issues or users through the Jira API.
- It declares no app storage, so it keeps no records of its own.
- It declares no external network access and no remote services, so it sends nothing to FirstTry or to any third party.
- As a result, version 2.2.0 does not collect, store or transmit personal data to FirstTry.

These statements are taken from the app's declared Forge manifest for version 2.2.0 and were checked against Atlassian's record of the released version.

## Proposed upgrade (not yet released)

A later version is being prepared. It is not available to customers until it is released and approved by a Jira site administrator. If released as proposed, it would:

- Read Jira configuration and activity metadata (projects, permission schemes, roles, groups and user accounts) using the permissions read:jira-work and read:jira-user, as the administrator who runs a check.
- Keep run snapshots in the app's own Atlassian-hosted Forge storage on your Jira site (permission storage:app).
- Produce evidence exports for the administrator who requests them.

Further proposals for that version:

- The collector is designed to record counts, group names, role names and project keys. It is designed not to store display names, email addresses or account IDs. This has been tested against test data only.
- The app declares no external network access, so exports and snapshots are not sent to FirstTry.
- Records written by earlier development builds of the app (not the released 2.2.0 app) may contain Jira account IDs. We have not confirmed whether any customer installation holds such records.

## Retention and deletion

- The app does not currently provide a customer-facing function to delete its stored data, and FirstTry does not state a retention period for it.
- Data in Atlassian-hosted Forge storage belongs to your site's installation. Atlassian documents that hosted storage is retained for 28 days after an app is uninstalled; Atlassian's documentation, not this page, governs that period.
- Version 2.2.0 stores no data, so there is nothing for it to retain or delete.

## What this page does not claim

This page makes no statement about GDPR, UK GDPR, CCPA or other legal compliance, about data residency, or about security certifications, and FirstTry does not currently publish a data processing agreement. The Atlassian Cloud terms and Atlassian's own privacy documentation govern the platform the app runs on.

## Contact

Privacy questions: [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions). Please do not include credentials or personal data in your first message. We do not guarantee a response time.
