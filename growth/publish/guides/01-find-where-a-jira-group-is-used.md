# How to find where a Jira group is used

**Problem:** Jira Cloud has no report that says "which projects can this group reach?" (Atlassian tracks the request as [JRACLOUD-71967](https://jira.atlassian.com/browse/JRACLOUD-71967)). A group can reach a project in two ways: it is named directly in a permission-scheme grant, or it is a member (actor) of a project role that the scheme grants permissions to.

## Manual method (UI)
1. Jira settings > Issues > **Permission schemes**. For each scheme, open it and look for the group in the grant list (Browse Projects, Administer Projects, ...). The scheme page lists the projects that use it.
2. For each project that uses a role-based grant: Project settings > **People**, and check whether the group is an actor of the role.
3. Also check applications and automation rules that name the group; those are separate from project access.

## Scripted method (REST API)
Set three shell variables first: `SITE=https://your-site.atlassian.net`, `EMAIL=you@example.com`, `TOKEN=<an Atlassian API token created at id.atlassian.com>`. Use `curl -s -u "$EMAIL:$TOKEN"` for every call. The account must be a Jira administrator for the project-level calls.

**Direct grants** (group named in a scheme):
```
curl -s -u "$EMAIL:$TOKEN" "$SITE/rest/api/3/permissionscheme?expand=all" > schemes.json
jq -r --arg g "my-group" '.permissionSchemes[] | {name, perms:[.permissions[] | select(.holder.type=="group" and .holder.parameter==$g) | .permission]} | select(.perms|length>0) | [.name, (.perms|join(";"))] | @csv' schemes.json
```
**Which projects use a scheme:** `GET /rest/api/3/project/{key}/permissionscheme` returns the scheme id and name for one project; loop over `GET /rest/api/3/project/search`.

**Role-based access:** `GET /rest/api/3/project/{key}/role` returns role names with URLs; `GET /rest/api/3/project/{key}/role/{id}` lists the role's actors (users and groups). A group that is an actor of a role holding a permission reaches that project.

## Limits
- Nested groups are not expanded.
- Dynamic holders (reporter, assignee, project lead) are not groups and are not shown here.
- Team-managed projects use their own access settings; the scheme endpoints are not documented for them.

## References
- Jira Cloud REST API: [permission schemes](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-permission-schemes/), [project roles](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-project-roles/)
- Feature request: [JRACLOUD-71967](https://jira.atlassian.com/browse/JRACLOUD-71967)

**Optional shortcut:** FirstTry Evidence produces this group-to-project table for company-managed projects and exports it as CSV.

---
*Disclosure: this guide is published by the makers of FirstTry Evidence, an optional Jira Cloud app that automates parts of these checks. Every step above works without it. Snippets were run against a Jira Cloud test site on 2026-12-02. Atlassian can change its APIs; check the linked reference.*
