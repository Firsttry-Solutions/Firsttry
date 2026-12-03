# Privacy statement: rewrite draft for owner and counsel review (NOT published)

Reconciled against: the current collector and exports (this branch), the manifest scopes, and the investigation in HISTORICAL_PERSONAL_DATA.md. It deliberately drops the historical "no PII / no personal data" claim.

> **FirstTry Evidence: privacy statement (draft)**
>
> **Who we are.** FirstTry Evidence is an app for Jira Cloud. Contact: contact.us@opsiq.solutions *(provisional shared contact: not yet verified as a monitored support, security-disclosure and privacy channel; see CONTACT_AND_SECURITY_STATUS.md before publication)*.
>
> **What the app reads.** When a Jira administrator selects *Refresh now*, the app reads, through the Jira Cloud REST API and read-only: the list of accounts (account type, active state, and, transiently, account IDs to look up group membership), group membership of each account (to recognise administrator groups), projects (key, name, type, style), permission schemes, project roles and role actors (groups and users). It requests the permissions `read:jira-user`, `read:jira-work` and `storage:app`.
>
> **What the app stores.** In your Jira site's Forge storage (installation-scoped; not shared with other customers): counts of accounts by type; counts of members of administrator groups; names of administrator groups; project keys, names and types; permission-scheme names; names of groups and project roles that hold Browse or Administer permission on a project; counts of individual users with grants; timing and completeness of each collection; and a history of previous collections. **The current version is designed not to store account names, e-mail addresses or account identifiers; this was checked by test and by inspecting a real snapshot and pack, but we do not claim that no personal data of any kind can appear** (group, project and scheme names are chosen by you and can contain personal names). Group names and project names are configuration that you control and may contain personal names if you chose such names.
>
> **What the app exports.** An Evidence Pack you download contains the same information (PDF report, CSV tables, structured data, a manifest of SHA-256 hashes). It is generated inside the app's Forge function (running on Atlassian's Forge platform, not in your browser and not on a FirstTry server) from data in your Jira site's storage, returned to your browser as a file and downloaded by you. FirstTry does not receive the file.
>
> **What we receive.** FirstTry does not transmit evidence, account data or telemetry out of your Jira site. Forge platform logs of the app are visible to the vendor (the developer console), as for every Forge app. The app writes counts, timings, snapshot identifiers, SHA-256 hashes, error codes and, in some diagnostic lines, names of groups, project roles and permission schemes. Measured on a real run: no account IDs, display names or e-mail addresses were present in the log extract. Log retention is set by Atlassian (about 30 days; sources differ, to be confirmed in the console). Support requests you send us are handled as ordinary correspondence.
>
> **Earlier versions.** Earlier versions of the app had different functionality (including a scheduled daily check, now removed, and an access-review function that could have stored Atlassian account IDs). We have not been able to inspect production storage and cannot confirm that no earlier version stored account identifiers. We are carrying out a limited review and will state the outcome. This statement describes the current version only. If you are an existing customer and want a statement for your site, contact us.
>
> **Retention and deletion.** Collections are kept in your site's Forge storage with no automatic expiry; the history list keeps the latest 100 collections (we do not apply a 90-day or other time-based deletion). After you uninstall the app, Atlassian retains the hosted storage for 28 days so that it can be restored if the uninstall was a mistake, and then deletes it; during that period you can ask Atlassian for recovery or removal. We do not currently provide an in-app delete function or a vendor deletion procedure; requests to remove data are handled manually and are not yet a documented, tested process. *(Owner decision: whether to add an in-app delete function.)* Evidence Packs you have downloaded are your files and are not controlled by us.
>
> **Your control.** Only Jira administrators can collect and export. No Jira configuration is changed by the app.
>
> **Limits.** The evidence is a view of Jira's permission configuration: it does not resolve nested groups, dynamic holders, issue-level security or team-managed access settings, and it is not a certification. Evidence Packs are unsigned: they show integrity, not who produced them.

## Items that must be resolved before this can be published
1. Contact verification and monitoring (section below in CONTACT_AND_SECURITY_STATUS.md).
2. Confirmation of Forge log retention in the developer console (about 30 days is from documentation only) and of who in the vendor organisation can read them.
3. Counsel review for GDPR role statements (controller/processor), international transfers and the Marketplace Privacy and Security tab answers; none are asserted here.
4. Decision on an in-app delete function and on a documented, tested manual deletion procedure; until then the policy must say none exists.
5. The old policy text on the live Pages site must be replaced by this or withdrawn (PRs #14, #22 contain containment only).

6. Replace obsolete firsttry.run contact addresses on the live pages (PR #22, contained in #23, unmerged). Security-contact registration and monitoring are owner-side and are not self-attested here.
7. Status: **not approved for publication**; no reporting scope (`report:personal-data`) is requested and none should be unless the historical assessment proves hits and the owner approves.
