# How to export Jira project permissions

**Problem:** There is no built-in CSV export of project permissions (requested in [JRACLOUD-68146](https://jira.atlassian.com/browse/JRACLOUD-68146), [JRACLOUD-78623](https://jira.atlassian.com/browse/JRACLOUD-78623)).

## What you can export
1. **Scheme grants** (who holds which permission in each scheme).
2. **Which project uses which scheme.**
3. **Role membership per project** (who is in each role).

Set three shell variables first: `SITE=https://your-site.atlassian.net`, `EMAIL=you@example.com`, `TOKEN=<an Atlassian API token created at id.atlassian.com>`. Use `curl -s -u "$EMAIL:$TOKEN"` for every call. The account must be a Jira administrator for the project-level calls.

```
# 1. Scheme grants as CSV: scheme, permission, holder type, holder parameter
curl -s -u "$EMAIL:$TOKEN" "$SITE/rest/api/3/permissionscheme?expand=all" | jq -r '.permissionSchemes[] as $s | $s.permissions[] | [$s.name,.permission,.holder.type,(.holder.parameter // "")] | @csv' > scheme_grants.csv

# 2. Project to scheme
for K in $(curl -s -u "$EMAIL:$TOKEN" "$SITE/rest/api/3/project/search?maxResults=100" | jq -r '.values[].key'); do
  curl -s -u "$EMAIL:$TOKEN" "$SITE/rest/api/3/project/$K/permissionscheme" | jq -r --arg k "$K" '[$k,.name] | @csv'
done > project_scheme.csv
```
For more than 100 projects, page `project/search` with `startAt`. Role membership: see the guide on finding where a group is used.

## Limits
- The holder parameter for roles and users is an id, not a name: join it with role and user lists if you need names.
- Personal data: user holders contain account ids. Handle the files accordingly.
- This exports configuration, not effective access: nested groups, dynamic holders and issue-level security are not resolved.

## References
- [Permission schemes API](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-permission-schemes/), [Projects API](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-projects/)

**Optional shortcut:** FirstTry Evidence exports findings, project access and group-to-project access as CSV in an Evidence Pack.

---
*Disclosure: this guide is published by the makers of FirstTry Evidence, an optional Jira Cloud app that automates parts of these checks. Every step above works without it. Snippets were run against a Jira Cloud test site on 2026-12-02. Atlassian can change its APIs; check the linked reference.*
