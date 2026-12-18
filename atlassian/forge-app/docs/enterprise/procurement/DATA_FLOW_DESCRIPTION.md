# Data-flow description (DRAFT)

> DRAFT - NOT LEGAL ADVICE - REQUIRES LEGAL REVIEW. For owner review only. Not published, not offered to any customer, creates no commitment. Facts marked UNKNOWN or UNVERIFIED are not established. No certification or attestation is claimed (no SOC 2, no ISO 27001, no Atlassian Cloud Fortified or Enterprise status).

## Facts from the repository (manifest.yml, 2026-12-08, integration/r72-successor)
- Permissions: scopes read:jira-user, read:jira-work, storage:app. No external fetch permission and no remotes block: the app declares no external egress.
- Modules: Jira gadget and admin page (UI resource), one resolver function, one hourly scheduled trigger (no-op unless an administrator opts in and the installation is licensed), one queue consumer. All run on Atlassian Forge.
- Storage: Forge hosted storage (key-value store and custom entities). No database, queue or object store operated by FirstTry.

## Flow
1. An administrator opens the app in Jira. The UI (served from Forge) calls the Forge resolver.
2. The resolver reads Jira configuration data (permission schemes, project roles, groups, projects, user counts by account type) through Jira REST with the permissions above.
3. Results are written to Forge hosted storage for that installation (per-installation scoping is provided by Forge: Atlassian storage documentation).
4. An administrator may download an evidence pack. The download is an administrator action; once downloaded, the file is outside the app and cannot be deleted by it (privacy assessment DE-07).
5. If an administrator opts in, the scheduled trigger and queue consumer perform collection inside Forge using the app identity.

## What does not happen
- No data is sent to FirstTry, to any server operated by FirstTry or to a third party by the app code (no external egress declared).
- The documentation website is separate static hosting and receives nothing from the app.

## Open points
- Egress status of an administrator download for Atlassian's purposes: UNVERIFIED (privacy assessment DE-07).
- Hosted runtime behaviour (including the scheduled path) is not hosted-verified for the enterprise code on the integration branch.
