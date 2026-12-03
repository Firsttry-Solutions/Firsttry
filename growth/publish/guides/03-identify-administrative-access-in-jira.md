# How to identify administrative access in Jira Cloud

Administrative access comes in three different layers. Review them separately.

| Layer | What it is | Where to look |
|---|---|---|
| Site / organisation admin | Manages the Atlassian site and users | Atlassian Administration > Directory / Admins |
| Jira administrator | Global permission "Administer Jira" | Jira settings > System > Global permissions (which groups hold it) and the members of those groups |
| Project administrator | "Administer Projects" in a project | Each permission scheme's grants and the project's roles |

## Steps
1. Open Global permissions and note every group that holds **Administer Jira**. Typical Cloud group names are `site-admins`, `administrators` and `jira-admins-<site>`, but names are only convention: use the list from Global permissions.
2. For each group, list members (Jira settings > User management > Groups, or `GET /rest/api/3/group/member?groupname=...`, which needs the Browse users and groups permission).
3. Project administrators: for each permission scheme, find the **Administer Projects** grants (see the guide on exporting project permissions) and the members of the roles granted.
4. Record accounts that are inactive, external (customer/portal accounts) or app accounts; these are not people and are reviewed differently.

## Limits
- Counting by group *name* can miss custom admin groups. Use the grant list as the source of truth.
- Project-level checks do not show global administrators, who bypass project permissions.

## References
- [Groups API](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-groups/), [Permission schemes API](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-permission-schemes/)

**Optional shortcut:** FirstTry Evidence reports administrator-group membership (by group name, labelled approximate) and groups holding Administer Projects.

---
*Disclosure: this guide is published by the makers of FirstTry Evidence, an optional Jira Cloud app that automates parts of these checks. Every step above works without it. Snippets were run against a Jira Cloud test site on 2026-12-02. Atlassian can change its APIs; check the linked reference.*
