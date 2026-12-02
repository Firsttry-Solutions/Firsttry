# How to run a Jira access review

A repeatable review has seven steps. A free workbook that follows them is provided with this guide ("Jira Access Review Workbook").

1. **Scope.** Period, site, reviewer, approver, projects in scope.
2. **Collect.** Users (admin export), project to scheme mapping, scheme grants, role membership, administrator groups. Keep the raw exports unchanged.
3. **Review.** For each group and project: is this access still appropriate? Flag accounts that left, inactive accounts, individual grants, broad grants (Any logged in user, Anyone) and administration rights.
4. **Decide.** Record a decision per finding (accept, remove, investigate, defer), who decided and when.
5. **Evidence.** Keep the exports, the decisions and the date. A SHA-256 of each file (`sha256sum file`) shows later that it was not changed.
6. **Remediate.** Administrators change the configuration in Jira. Do not rely on a tool to revoke access without review.
7. **Recheck.** Collect again after changes and confirm each finding is resolved. Repeat each period and compare (see the comparison guide).

## Limits
Jira's permission data does not show everything (dynamic holders, nested groups, issue-level security, team-managed access). State these limits in your review notes. Whether the process satisfies SOC 2, ISO 27001 or another framework is for your auditor to decide.

## References
- [Permission schemes API](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-permission-schemes/); requests showing the gap: [JRACLOUD-71967](https://jira.atlassian.com/browse/JRACLOUD-71967), [JRACLOUD-78623](https://jira.atlassian.com/browse/JRACLOUD-78623), [JRACLOUD-60418](https://jira.atlassian.com/browse/JRACLOUD-60418)

**Optional shortcut:** FirstTry Evidence automates steps 2, 3 (findings), 5 and 7 for Jira Cloud administrators.

---
*Disclosure: this guide is published by the makers of FirstTry Evidence, an optional Jira Cloud app that automates parts of these checks. Every step above works without it. Snippets were run against a Jira Cloud test site on 2026-12-02. Atlassian can change its APIs; check the linked reference.*
