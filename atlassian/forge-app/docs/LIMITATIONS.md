# Known Limitations

This file lists product and documentation limitations that reviewers or users should be aware of. Verified against the code in this tree on 2026-11-29.

- **Scope of the scan.** The access review reads the Jira user list, membership of the single group named `jira-administrators`, and the project list. It does not read permission schemes, project roles, other groups, workflow definitions or issue content. Completeness is always reported as PARTIAL and the risk tier as UNKNOWN.
- **Heuristics.** "External user" and "public project" indications come from name and flag heuristics (for example an email ending in `.com`, a project category containing "public"). They are labelled as heuristics and are not verified findings.
- **Limited lists.** The administrators list and the public-project key list are limited to 10 entries.
- **App-identity visibility.** The scan runs with the app's identity; users and projects that identity cannot see are not counted.
- **No continuous drift alerting.** The manifest declares one scheduled trigger, `ft-collection-pump` (hourly). It does nothing unless a Jira administrator has switched scheduled collection on (stored flag `scheduleEnabled`, default off) and the installation is licensed. There is no separate daily drift function in the manifest. The app can compare two stored inventory snapshots (before/after) when an administrator has taken both; it does not watch for change between them and does not alert.
- **No deletion or retention enforcement.** No clean-up job is active; the app deletes no stored scan data. See `DATA_RETENTION.md`.
- **Exports are not tamper-evident.** Digests in an export are content digests computed by the app. Only the latest stored scan record is exported.
- **Platform behaviour is not verified here.** Encryption at rest, data residency, backups, storage quotas and deletion on uninstall are provided by the Atlassian Forge platform; this repository has not verified them. See `PLATFORM_DEPENDENCIES.md`.
- **No live validation.** No run against a live Jira site and no customer validation of this build is recorded in this repository.
