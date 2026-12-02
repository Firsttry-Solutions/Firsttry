# Public trust defects and privacy statements (status 2026-12-02)

## Contacts
- The live public Trust Center (Pages site, fetched 2026-12-02) still shows five obsolete `firsttry.run` addresses (contact, support, security, privacy, emergency).
- The repository already contains the remediation as **separate, narrowly scoped PRs**: #14 (withdrawal of unsupported Trust Center claims, single Pages publication) and #22 (replace the obsolete contact with the provisional contact.us@opsiq.solutions, stacked on #14). A local Pages build from the integration branch (#23, which contains #14 and #22) was inspected on 2026-12-02: 74 files, **no `firsttry.run` string and no e-mail address at all** (the contact pages state that the channel is being set up). It was inspected, not published.
- **Cannot be made "verified operational"** by this work: the dotted address contact.us@opsiq.solutions is a provisional shared mailbox, not verified as a monitored, role-separated support, security-disclosure and privacy process (docs/CONTACTS.md). Release/publication mode stays blocked until the owner verifies monitoring (verify_release_mode.sh: contacts pending, approval record missing). The undotted "contactus" address is wrong and must not be used.
- Publication is a manual `workflow_dispatch` of docs.yml and needs owner approval; nothing was published or merged.

## Privacy policy accuracy
- `docs/privacy.html` (repository root) states "No Personally Identifiable Information (PII): No user emails, names, profile information, or personal data". That is **not verified** for earlier collector versions (they stored account identifiers) and must not be republished unchanged. The current collector (this branch) stores and exports no account identifiers, names or e-mail addresses; it does store group names, role names, project keys/names and counts. See docs/evidence-product/PRIVACY_AND_PERSONAL_DATA.md.
- Permissions: the app requests `read:jira-user`, `read:jira-work`, `storage:app` (unchanged). A privacy statement must say what is read (accounts for counting, projects, permission schemes, roles, groups) and what is stored.
- Retention and export statements in older documents describe features (180-day retention, schema 2.0, attested exports) that are not part of the supported product; they are withdrawn or contained by #14 but have not all been re-reconciled line by line.
- Personal Data Reporting API: not required for data the current collector stores (no account identifiers); would be required, with scope `report:personal-data`, for any version that stored them. Owner decision pending for earlier snapshots.

## What is needed before publication
Owner-verified monitored contact(s); an approved rewrite of the public privacy policy from the PRIVACY_AND_PERSONAL_DATA record; merge of #14 and #22 (or #23) under the exact-SHA policy; owner-triggered Pages publish. No certification, uptime or response-time commitment is made or proposed.
