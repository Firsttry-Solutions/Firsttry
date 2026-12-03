# Upgrading to the next version

This page is for Jira site administrators. It describes a proposed upgrade that has not yet been released. The version number is assigned by Atlassian when it is released and is not stated here.

## What stays the same

- Your current installation (version 2.2.0) keeps working until an administrator approves an update.
- No data is migrated or deleted by the update.

## Why new permissions are requested

Atlassian requires a Jira site administrator to approve any new app permission. Updates that add permissions are not applied automatically; each site decides for itself.

- **read:jira-work**: lets the app read projects, workflows and permission schemes so it can build access evidence. It cannot change Jira data.
- **read:jira-user**: lets the app resolve account details for people shown in permission and role configuration. Read-only.
- **storage:app**: lets the app keep its own evidence snapshots in Atlassian-hosted storage on your site. Nothing is sent to FirstTry.

## What happens if you do not approve

The app stays on the version you have. Nothing is removed.

## If you change your mind

Atlassian does not document a way to downgrade an app. You can uninstall it; Atlassian documents that hosted app storage is retained for 28 days after uninstall. Contact us at [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions) before uninstalling if you need help.

## What is still to be confirmed

The final permission list, the data stored and the exports are described in [Privacy](privacy-policy.html). They are proposals until the upgrade is released.
