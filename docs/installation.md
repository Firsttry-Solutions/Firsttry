# Installation

**App**: FirstTry - Audit Evidence Snapshot for Jira (release 3.0.0, Jira Cloud)  
**Last updated**: 2026-12-11

This guide is for Jira site administrators. Installing, updating and approving permissions require the Jira site administrator role.

## Install

1. Open the app's listing on the Atlassian Marketplace for Jira Cloud and select **Get it now**.
2. Review and approve the three permissions the app requests (see below).
3. In Jira, open **Settings**, **Apps**, **Manage apps** and confirm the app is enabled.

## Permissions the app requests

| Permission | Why |
|---|---|
| `read:jira-user` | Count and classify accounts during a collection. Account ID, display name and e-mail address are read in memory. |
| `read:jira-work` | Read projects, project roles, groups and permission schemes (read-only). |
| `storage:app` | Keep snapshots and related records in the app's own Atlassian Forge storage. |

The app has no Jira write access and declares no external network permission. See [Permissions and scopes](PERMISSIONS_AND_SCOPES.md) and the [Privacy Policy](privacy.html).

## Update from an earlier release

Release 3.0.0 asks for permissions that release 2.2.0 did not, so it is not applied automatically. A Jira site administrator must approve the update in Jira (Apps, Manage apps). Atlassian does not send an e-mail for this approval. Until an administrator approves, the site stays on its current release. See Atlassian's documentation on [managing an installed app](https://support.atlassian.com/organization-administration/docs/managing-an-installed-app/) and [Forge app versions](https://developer.atlassian.com/platform/forge/versions/).

## First collection

1. As a Jira administrator, open **Jira settings, Apps, FirstTry Evidence**, or add the gadget "FirstTry: Audit Evidence for Jira" to a Jira dashboard.
2. A new installation shows an empty state, because nothing has been collected yet. Select **Refresh now**.
3. Wait for the collection to finish; a larger site takes longer. The page then shows the snapshot.

Before you rely on the absence of a finding, compare the projects in the evidence with the projects in Jira by project key. In release 3.0.0 the app reports the projects it can see and does not verify that every project on the site was read. See the [User guide](user-guide.md).

## Uninstall

1. In Jira, open **Settings**, **Apps**, **Manage apps**.
2. Select the app and choose **Uninstall**.

Atlassian removes the app's Forge storage when the app is uninstalled. Soft-deleted copies and backups that Atlassian keeps follow Atlassian's own retention policy, which FirstTry Solutions cannot shorten and does not state a deadline for. Evidence packs you downloaded are files you hold; delete them separately.

In-app deletion has a known limit in release 3.0.0: it does not remove every stored record and can still report completion (status records and an installation identifier remain). This was reproduced in a synthetic test only; behaviour on a customer site has not been observed or confirmed. Do not rely on it for full erasure. A fix is in preparation; no date is given.

## Requirements

- Jira Cloud. Jira Data Center and Jira Server are not supported.
- A Jira site administrator to install, update and approve permissions; a Jira administrator to collect, export and delete evidence.

## Help

See [Support](support.html). Contact: contact.us@opsiq.solutions.
