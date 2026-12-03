# Security Overview

This page describes the security properties of the FirstTry Evidence app for Jira that can be checked today. It separates the released version from a proposed upgrade.

## Currently released version (2.2.0)

- Runs entirely on Atlassian Forge inside your Jira Cloud site.
- Adds one Jira administration page.
- Declares no Jira permissions (scopes), no app storage, no external network access and no remote or web-trigger modules.
- Licensing is not enabled.

## Proposed upgrade (not yet released)

If released as proposed, the app would add a dashboard gadget and read Jira data with read:jira-work and read:jira-user, and store snapshots with storage:app. It would still declare no external network access and make no Jira write calls. The permission increase requires approval by a Jira site administrator.

## What Atlassian provides

- Forge runs apps in an isolated runtime and applies the egress rules declared in the app manifest. Where the app declares no egress, it cannot call external internet services.
- Data in Forge hosted storage is encrypted at rest by Atlassian. See Atlassian's Forge security and storage documentation.

## What the app does not provide

- Exports carry SHA-256 digests for integrity checking. A digest is not a signature and does not prove who created a file.
- The app does not provide a customer-facing data deletion function.
- FirstTry does not currently publish a penetration test, a compliance certification or a data processing agreement, and makes no claim of any.

## Reporting a problem

See [Security Contact](security-contact.html) and the [Vulnerability Reporting](vulnerability-disclosure-policy.html) page. General correspondence: [contact.us@opsiq.solutions](mailto:contact.us@opsiq.solutions).
