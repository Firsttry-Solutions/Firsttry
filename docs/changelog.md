# Changelog

**App**: FirstTry - Audit Evidence Snapshot for Jira

## Release 3.0.0 (Atlassian Marketplace, 2026-12-05)

- Dashboard gadget and an administration page (Jira settings, Apps, FirstTry Evidence).
- A Jira administrator collects an access evidence snapshot with **Refresh now**.
- A Jira administrator can export the stored evidence as an evidence pack with an offline verifier, and can start a deletion of stored evidence.
- Scopes: `read:jira-user`, `read:jira-work`, `storage:app`. Installations of release 2.2.0, which requested no scopes, receive 3.0.0 only after a Jira administrator approves these permissions.
- No scheduled triggers and no web triggers.

### Known limits in release 3.0.0

- In-app deletion does not remove every stored record and can still report completion (status records and an installation identifier remain). This was reproduced in a synthetic test only; behaviour on a customer site has not been observed or confirmed. A fix is in preparation; no date is given.
- The app reports the projects it can see and does not verify that every project on a site was read.
- That every snapshot is registered in the integrity chain, and automatic expiry of stored records, have not been verified.

## Release 2.2.0

- Added an administration page. Requested no scopes.

See [Security](security.html), [Privacy](privacy.html) and [Support](support.html).
