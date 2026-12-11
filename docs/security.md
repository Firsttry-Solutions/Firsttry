# Security

App: FirstTry - Audit Evidence Snapshot for Jira (release 3.0.0)  
Last updated: 2026-12-11

> This Markdown file is kept only so that older links keep working. The maintained page is [Security](security.html). Contact: contact.us@opsiq.solutions.

## Summary

- Scopes: `read:jira-work`, `read:jira-user`, `storage:app`. No Jira write scope. No external network permission, no remote endpoint, no web triggers and no scheduled triggers.
- Collecting, exporting and deleting evidence require a Jira administrator, checked on the server.
- Runtime, storage and tenant isolation and encryption are provided by Atlassian Forge. The evidence pack is unsigned.
- Deletion limit in 3.0.0: in-app deletion does not remove every stored record and can still report completion (status records and an installation identifier remain). This was reproduced in synthetic tests only; behaviour on a customer site has not been observed or confirmed. Do not rely on it for full erasure. A fix is in preparation; no date is given.
- The integrity chain registration of every snapshot has not been verified for release 3.0.0. The app reports the projects it can see and does not verify that every project was read.
- The app holds no security certification and no attestation. No independent audit or penetration test is claimed. No availability or response-time commitment is made.

Report a vulnerability privately to **contact.us@opsiq.solutions** with "Security" in the subject line. See the [vulnerability disclosure policy](vulnerability-disclosure.html).

Full text: [Security](security.html). Related: [Privacy](privacy.html) | [Support](support.html)
