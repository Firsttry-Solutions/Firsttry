# Privacy

App: FirstTry - Audit Evidence Snapshot for Jira (release 3.0.0)  
Last updated: 2026-12-11

> This Markdown file is kept only so that older links keep working. The maintained page is [Privacy policy](privacy.html). Contact: contact.us@opsiq.solutions.

## Summary

- The app reads projects, project roles, groups, permission schemes and the Jira user list (account ID, display name, e-mail address, account type) read-only during a collection started by a Jira administrator, and stores results in Atlassian Forge app storage. It declares no external network permission and no remote endpoint.
- The statement that the app handles no personal data is not made. Whether account identifiers are retained in stored snapshots has not been verified for release 3.0.0.
- Deletion limit in 3.0.0: in-app deletion does not remove every stored record and can still report completion (status records and an installation identifier remain). This was reproduced in synthetic tests only; behaviour on a customer site has not been observed or confirmed. Do not rely on it for full erasure. A fix is in preparation; no date is given.
- FirstTry Solutions claims no retention period of its own and holds no independent copy of your evidence. Retention after uninstall is determined by Atlassian; see the HTML privacy policy for Atlassian's documented periods.
- The app holds no certification and no independent audit is claimed.

Full text: [Privacy policy](privacy.html). Related: [Security](security.html) | [Support](support.html) | [Subprocessors](subprocessors.md)
