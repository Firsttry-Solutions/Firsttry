# Security

**App**: FirstTry - Audit Evidence Snapshot for Jira (Atlassian Forge app, Jira Cloud)  
**Applies to**: release 3.0.0  
**Last updated**: 2026-12-11

This page describes what the app does and does not do, and where its limits are. It is not a certification and not an attestation.

## What the app does

A Jira administrator selects **Refresh now** to collect an access evidence snapshot of the Jira site (administration page: Jira settings, Apps, FirstTry Evidence, or the dashboard gadget). The app stores the result in Atlassian Forge app storage and lets an administrator export it as an evidence pack or start a deletion.

## Permissions (scopes)

The app declares three scopes:

- `read:jira-work`: read projects, project roles, groups and permission schemes.
- `read:jira-user`: read the user list and group membership to count and classify accounts. Account ID, display name, e-mail address and account type are read in memory during a collection.
- `storage:app`: keep snapshots and related records in the app's own Forge storage.

The app has no Jira write scope. See [Permissions and scopes](PERMISSIONS_AND_SCOPES.md).

## Properties

- **Administrator-only actions**: collecting, exporting and deleting evidence require a Jira administrator, checked on the server for every request.
- **Network**: the app declares no external network permission and no remote endpoint. Under the Forge permission model the app is therefore not permitted to call hosts outside Atlassian. The app has no web triggers and no scheduled triggers. A source scan exists as a cross-check; it is lexical and is not proof that no call can be made.
- **Platform security**: runtime isolation, storage isolation, encryption and tenant isolation are provided by the Atlassian Forge platform. The app adds no encryption of its own.
- **Evidence pack**: the pack lists a SHA-256 digest for every file, and an offline verifier is included. Verification shows that the files are consistent and unmodified; it does not show who produced the pack. The pack is unsigned.

## Limits and known issues in release 3.0.0

- **Deletion**: in-app deletion does not remove every stored record and can still report completion (status records and an installation identifier remain). This was reproduced in a synthetic test only; behaviour on a customer site has not been observed or confirmed. Do not rely on it for full erasure. A fix is in preparation; no date is given.
- **Integrity chain**: that every snapshot is registered in the app's SHA-256 hash chain has not been verified for release 3.0.0. The chain does not prevent a Jira administrator or Atlassian from deleting or altering stored records.
- **Project coverage**: the app reports the projects it can see. It does not verify that every project on a site was read. Compare the projects in the evidence with the projects in Jira by project key before relying on an absence of findings.
- **Personal data**: the statement that the app handles no personal data is not made. See the [Privacy Policy](privacy.html).
- **Logs**: log content on the platform is subject to Atlassian's own retention.

## What is not claimed

The app holds no security certification and no attestation. No independent audit or penetration test is claimed. No availability or response-time commitment is made. The app does not determine whether a Jira site complies with any standard.

## Reporting a vulnerability

Send a private report to **contact.us@opsiq.solutions** with "Security" in the subject line. Describe the issue and how to reproduce it. Do not include evidence packs, account data or secrets, and please do not disclose the issue publicly before we have had a chance to fix it. See the [vulnerability disclosure policy](vulnerability-disclosure.md). Report problems in Atlassian Forge or Jira Cloud themselves to Atlassian.

## Related pages

[Privacy](privacy.html) | [Support](support.md) | [Subprocessors](subprocessors.md) | [Atlassian Forge security overview](https://developer.atlassian.com/platform/forge/security-overview/)
