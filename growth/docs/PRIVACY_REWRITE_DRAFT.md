# Privacy statement: rewrite draft for owner and counsel review (NOT published)

Reconciled against: the current collector and exports (this branch), the manifest scopes, and the investigation in HISTORICAL_PERSONAL_DATA.md. It deliberately drops the historical "no PII / no personal data" claim.

> **FirstTry Evidence: privacy statement (draft)**
>
> **Who we are.** FirstTry Evidence is an app for Jira Cloud. Contact: contact.us@opsiq.solutions *(provisional shared contact: not yet verified as a monitored support, security-disclosure and privacy channel; see CONTACT_AND_SECURITY_STATUS.md before publication)*.
>
> **What the app reads.** When a Jira administrator selects *Refresh now*, the app reads, through the Jira Cloud REST API and read-only: the list of accounts (account type, active state, and, transiently, account IDs to look up group membership), group membership of each account (to recognise administrator groups), projects (key, name, type, style), permission schemes, project roles and role actors (groups and users). It requests the permissions `read:jira-user`, `read:jira-work` and `storage:app`.
>
> **What the app stores.** In your Jira site's Forge storage (installation-scoped; not shared with other customers): counts of accounts by type; counts of members of administrator groups; names of administrator groups; project keys, names and types; permission-scheme names; names of groups and project roles that hold Browse or Administer permission on a project; counts of individual users with grants; timing and completeness of each collection; and a history of previous collections. **The current version does not store account names, e-mail addresses or account identifiers.** Group names and project names are configuration that you control and may contain personal names if you chose such names.
>
> **What the app exports.** An Evidence Pack you download contains the same information (PDF report, CSV tables, structured data, a manifest of SHA-256 hashes). It is generated in your browser session from data in your Jira site's storage and is not sent to us.
>
> **What we receive.** FirstTry does not transmit evidence, account data or telemetry out of your Jira site. *(Verify before publication: Forge platform logs of the app are visible to the vendor, as for every Forge app; the app logs counts, timings and error codes, not account identifiers.)* Support requests you send us are handled as ordinary correspondence.
>
> **Earlier versions.** Earlier versions of the app were built differently. We are reviewing whether they could have stored account identifiers in your site's storage; we have found no evidence that they did in production. If you are an existing customer and want a statement for your site, contact us.
>
> **Retention and deletion.** Collections are kept in your site's storage until the app is uninstalled (the platform then removes the storage) or an administrator asks us to remove them. The history list keeps the latest 100 collections. We do not currently provide an in-app delete function. *(Owner decision: whether to add one.)*
>
> **Your control.** Only Jira administrators can collect and export. No Jira configuration is changed by the app.
>
> **Limits.** The evidence is a view of Jira's permission configuration: it does not resolve nested groups, dynamic holders, issue-level security or team-managed access settings, and it is not a certification. Evidence Packs are unsigned: they show integrity, not who produced them.

## Items that must be resolved before this can be published
1. Contact verification and monitoring (section below in CONTACT_AND_SECURITY_STATUS.md).
2. Confirmation of what Forge platform logs retain and who can read them (developer console).
3. Counsel review for GDPR role statements (controller/processor), international transfers and the Marketplace Privacy and Security tab answers; none are asserted here.
4. Decision on an in-app delete function.
5. The old policy text on the live Pages site must be replaced by this or withdrawn (PRs #14, #22 contain containment only).
