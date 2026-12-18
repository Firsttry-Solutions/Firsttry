# Evidence Forge — personal data handling (decision record)

Status: internal engineering record for owner review. It is not a published privacy policy and does not replace one.

Sources read (HISTORICAL, as of their stated dates; re-check before relying on them): Forge "User privacy guidelines" (last updated 2024-10-30) and "View app storage" (last updated 2024-10-30).

## What Atlassian requires (from the guidelines)

- Apps that store personal data about Atlassian accounts must report the account IDs they store through the Personal Data Reporting API (`POST https://api.atlassian.com/app/report-accounts/`, up to 90 accounts per request, default cycle 7 days, `closed` means erase, `updated` means refresh).
- Using that API requires the manifest scope `report:personal-data`.
- Atlassian recommends not storing user personal data and retrieving it when needed.
- An account ID is an identifier of a natural person's account. It is not anonymous.

## Decision

The collector in this version (evidence schema `firsttry-evidence/4`, pack format 4) is designed not to persist, display or export any Atlassian account ID, display name or e-mail address, and the checks listed below found none. It stores aggregates, the project inventory (Jira project ID, key, name, type and style) and per-dataset coverage (counts, reason codes and the keys of projects the app could not read).

**This is a design statement about account identifiers, not a conclusion that the stored data is free of personal data.** Project keys and names, group names and role names are customer-defined free text. A customer can name a project, group or role after a person or include a person's name, and the app cannot detect or filter that. Whether such customer-defined text, stored for 90 days without an associated account ID, triggers Atlassian's personal-data reporting obligations is **not established**. A clarification request to Atlassian has been PREPARED but has NOT been submitted: its submission is DEFERRED_OWNER_CONNECTIVITY (owner connectivity). ECOHELP-193625 is a SEPARATE, existing pending privacy review; it is not that request and does not answer it. The same open question covers the short-lived deletion-confirmation binding derived from an account ID (never the raw ID) and the Marketplace `storesPersonalData` setting (currently false, not reconciled).

An unchanged manifest scope list (the scopes in this version are the same as in the previous release) says nothing about what customer-defined text is stored and is not evidence about personal-data processing. Therefore no conclusion is recorded that no personal-data processing needs reporting. The manifest scope `report:personal-data` is not requested in this version; whether it is required is **undecided** and depends on Atlassian's answer. This is neither a waiver nor a resolution of any reporting obligation.

## Inventory by stage (collector from this version)

| Stage | Account IDs | Names / e-mail | Other |
|---|---|---|---|
| Read from Jira (in function memory only) | Yes: user search returns them; they are used once for the group lookup `GET /rest/api/3/user/groups?accountId=` | Returned by Jira, never read | account type, active flag |
| Written to Forge storage | No (the deletion-confirmation binding is a one-way derivation of an account ID, short-lived; see the open question above) | No | counts by type, active/inactive counts, administrator-group member COUNT, administrator group NAMES, project ID/key/name/type/style/team-managed visibility flag, collection timing and page counts, canonical hash |
| Logged | No (calls are logged without identifiers; the evidence-pack log carries hashes only) | No | - |
| Displayed in the dashboard | No | No | counts, findings, project inventory |
| Exported in the Evidence Pack | No | No | same as stored |

Group, role, project key and project name values are customer-defined text. They are normally organisational configuration, but a customer can name a project, group or role after a person, and the app cannot detect or filter that. They are therefore not asserted to be free of personal data (see Decision).

## Verified on the demo site (HISTORICAL: observation as of 2026-12-02, not a current fact)

As of 2026-12-02, the collected snapshot and the generated pack were searched for `accountId`, `displayName`, `emailAddress` and `@`. The only match is the text of the endpoint name `GET /rest/api/3/user/groups?accountId=` in the method description.

## What is not resolved

1. **Earlier snapshots.** Earlier collector versions (before this change) stored account IDs in snapshots (HISTORICAL observations, as of the dates they were made and not current facts: for example the development installation's round-2 snapshot, and `ft:snapshot:governance:*` records written by older releases). Whether any production installation holds such records is **not determined** (HISTORICAL, as of the date it was recorded: production was last deployed 2026-03-14; this is not re-verified here, and production storage cannot be inspected: the developer console does not show production unencrypted storage). Those records are not deleted by this change; deleting historical production evidence is outside this authorisation. If any exist, Atlassian's reporting obligation applies to them and would need the scope above plus a reporting job: this must be decided by the owner before any production release.
2. **Public documents.** `docs/privacy.html` (repository root) states "No Personally Identifiable Information (PII): No user emails, names, profile information, or personal data". That statement is not verified for earlier versions and must not be reused for this product until the point above is resolved. It has not been edited here because it is a public, legal-facing statement.
3. **Retention.** Snapshot payloads, the latest-snapshot pointers and the history index are written with a 90-day Forge KVS time-to-live (`src/infra/retention.ts`, `RETENTION_DAYS = 90`); Atlassian deletes expired data asynchronously and reads refuse expired records; the history index lists at most 100 entries; records written before TTLs existed are purged opportunistically after a successful collection. Uninstall behaviour for Forge storage is governed by the platform. Records already exported in a pack are outside this retention (the administrator controls them).

## Viewing stored data (direct storage evidence)

The developer console (Storage, then site, then environment) shows unencrypted key/value storage for development and staging only; it does not show production unencrypted storage, encrypted storage contents or custom-entity data. There is no CLI command or public inspection endpoint. This app uses the legacy key-value `storage` API. Direct inspection is therefore an owner browser action for the development environment only; otherwise persistence is evidenced by write-then-read-back in Forge logs.

## Data added or exposed by this version (checked against the source and by a test run on 2026-12-05; no broader audit)

Project IDs and the keys of projects the app could not read are business configuration, not account identifiers. Project keys and names are customer-defined free text that can contain a person's name; nothing here is asserted to be free of personal data.

| Data | Where stored | Who can read it | Exported | Deletion |
|---|---|---|---|---|
| Jira project IDs (numeric identifiers) of the projects the app could read | Forge KVS (legacy `storage` API), per installation (storage is scoped to the installation; no tenant identifier is stored in keys), in the snapshot payload (`projectInventory[].id`), and, for projects named in a finding, in the history index (`findingProjectIds`, project key to ID) | Jira administrators only: the dashboard summary, history and comparison are returned only after `isJiraAdmin()`; the pack export action is administrator-gated | In the pack's `evidence.json` (`projects.inventory[].id`) only; not in the PDF or the CSV files | 90-day TTL; administrator-confirmed deletion of all stored snapshots (`ft_deleteSnapshots_v1`, administrator-gated) |
| Keys of projects that exist for the collecting administrator but that the app could not read (up to 200; the exact count is also stored); names of those projects are NOT stored | Same storage, in the snapshot's `collection.coverage.projects` (`notVisibleToAppKeys`) | Same administrator gate (returned in the administrator-only summary payload; the current dashboard text shows the count and reason, not the keys) | In `evidence.json` (`collection.coverage.projects.notVisibleToAppKeys`); the PDF, `coverage.csv` and `findings.csv` carry counts and reasons only | Same |
| Coverage counts, reason codes, pages read | Same | Same | `evidence.json`, `coverage.csv`, `report.pdf`, `manifest.json` (`coverageOverall`) | Same |

The administrator downloads and controls any exported pack; the app does not transmit it anywhere. Tenant isolation of the storage is a Forge platform property, not something this repository verifies beyond keeping keys free of tenant identifiers.
