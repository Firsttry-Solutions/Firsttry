# Permissions and Scopes

Release 3.0.0 of FirstTry - Audit Evidence Snapshot for Jira. Last updated 2026-12-11.

## Forge Manifest

The scopes below are the ones declared by the deployed Marketplace release 3.0.0. Atlassian shows them to a Jira administrator for approval at installation and at update.

## Declared Scopes (List EXACT)

- `read:jira-work`
- `read:jira-user`
- `storage:app`

The app declares no Jira write scope, no external network permission, no remote endpoint, no web trigger and no scheduled trigger.

## Least Privilege Rationale

- `read:jira-work`: read projects, project roles, groups and permission schemes (read-only) to work out which groups and users can reach which projects.
- `read:jira-user`: read the user list and group membership to count and classify accounts (for example active or inactive, customer or app). Account ID, display name and e-mail address are read in memory during a collection that an administrator starts. See the [Privacy Policy](privacy.html) for what is stored and what has not been verified.
- `storage:app`: keep snapshots and related records in the app's own Atlassian Forge storage.

Updating from an earlier release that requested no scopes needs approval of these permissions by a Jira administrator. See [Installation](installation.md).
