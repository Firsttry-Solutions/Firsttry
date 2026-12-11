# User Guide

**App**: FirstTry - Audit Evidence Snapshot for Jira (release 3.0.0, Jira Cloud)  
**Last updated**: 2026-12-11

This guide is for Jira administrators. Collecting, exporting and deleting evidence require a Jira administrator; the check is made on the server for every request.

## What the app does

The app reads who can access which projects on your Jira Cloud site (users, projects, project roles, groups and permission schemes), counts and classifies accounts, and lists findings. It keeps dated snapshots and lets an administrator export an evidence pack that can be verified offline. It does not change Jira permissions or data.

## Collect evidence

1. Open **Jira settings, Apps, FirstTry Evidence**, or the gadget "FirstTry: Audit Evidence for Jira" on a dashboard.
2. Select **Refresh now**. A collection is started only by an administrator selecting this button. Opening the app as any viewer also stores a small status record.
3. Wait for the collection to finish; the page then shows the snapshot.

## Read the findings

Each finding states what was detected, why it matters, its data source, its limits and what to check in Jira. Finding types in this release include projects that any signed-in user can browse, permissions granted directly to individual users, groups with project administration rights, public or anonymous project access, and team-managed projects (indicative only).

## Check coverage before you rely on the result

In release 3.0.0 the app reports the projects it can see. It does not independently verify that every project on your site was read, even when the page says the evidence was read completely.

- Compare the projects in the evidence with the projects in Jira by project key, not only by count. Treat any project you cannot match as not covered.
- A finding that disappears is not proof of a fix. A later snapshot can drop a finding because a project is no longer visible to the app. Confirm in Jira before you treat a finding as resolved.

## Export and verify evidence

1. Select **Download Evidence ZIP**. The pack contains a manifest, the evidence in JSON, a PDF report, CSV files, a README and an offline verifier. It contains no account names, e-mail addresses or account IDs.
2. To verify offline, with Node 18 or newer and no installation: `node verify.mjs <path-to-the-zip>`. The expected result is `INTEGRITY_VERIFIED`. Any other result means the pack is damaged, incomplete or modified.
3. Verification shows integrity, not authorship or coverage. The pack is unsigned. Keep it, and its hash, somewhere you trust.

## What the app does not evaluate

Issue content, comments and attachments; anything outside Jira Cloud project access; nested groups; issue-level security; per-user effective access. It does not certify that a Jira site complies with any regulation or standard.

## Delete evidence

A Jira administrator can start a deletion of stored evidence in the app. The app previews what will be removed and asks for a typed confirmation. Known limit in 3.0.0: in-app deletion does not remove every stored record and can still report completion (status records and an installation identifier remain). This was reproduced in a synthetic test only; behaviour on a customer site has not been observed or confirmed. Do not rely on it for full erasure. A fix is in preparation; no date is given. Uninstalling the app removes the app's Forge storage under Atlassian's retention policy. See [Installation](installation.md) and the [Privacy Policy](privacy.html).

## Help

See [Support](support.html). Contact: contact.us@opsiq.solutions.
