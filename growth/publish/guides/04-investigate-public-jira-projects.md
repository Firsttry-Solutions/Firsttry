# How to investigate public (anonymous) Jira projects

A project is readable without signing in only when its permission scheme grants **Browse Projects** to **Anyone** *and* anonymous access is allowed for the site.

## Steps
1. Jira settings > Issues > Permission schemes. Open each scheme and look at Browse Projects: is **Anyone** listed?
2. Note which projects use each scheme that has that grant.
3. Check the site-level setting that allows anonymous access (Global permissions / site settings). If anonymous access is not allowed, an "Anyone" grant has no practical effect, but should still be reviewed.
4. Separately, "Any logged in user" is not public: it means every user of the product.

Set three shell variables first: `SITE=https://your-site.atlassian.net`, `EMAIL=you@example.com`, `TOKEN=<an Atlassian API token created at id.atlassian.com>`. Use `curl -s -u "$EMAIL:$TOKEN"` for every call. The account must be a Jira administrator for the project-level calls.

```
curl -s -u "$EMAIL:$TOKEN" "$SITE/rest/api/3/permissionscheme?expand=all" | jq -r '.permissionSchemes[] | select(any(.permissions[]; .holder.type=="anyone")) | .name'
```
An empty result means no scheme grants anything to Anyone. Then map schemes to projects as in the guide on exporting project permissions.

## Limits
- The project field `isPrivate` describes the caller's visibility; it is not a statement about anonymous access.
- Team-managed projects and issue-level security are not covered by scheme data.

## References
- [Permission schemes API](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-permission-schemes/)

**Optional shortcut:** FirstTry Evidence raises a finding listing projects whose scheme grants Browse Projects to Anyone, and reports "not evaluated" when it cannot read the schemes.

---
*Disclosure: this guide is published by the makers of FirstTry Evidence, an optional Jira Cloud app that automates parts of these checks. Every step above works without it. Snippets were run against a Jira Cloud test site on 2026-12-02. Atlassian can change its APIs; check the linked reference.*
