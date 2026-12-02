# How to compare Jira access between review periods

Jira keeps no history of who could access what, so you compare two exports you saved yourself.

## Steps
1. Export the scheme grants and the project-to-scheme mapping each period, with the same method and column order (see the export guide). Name files by date.
2. Sort each file, then compare:
```
sort 2026-Q3_scheme_grants.csv > a.csv
sort 2026-Q4_scheme_grants.csv > b.csv
comm -23 a.csv b.csv > removed.csv   # present last period, gone now
comm -13 a.csv b.csv > added.csv     # new this period
```
3. Review `added.csv` first: new grants are where unexpected access appears.
4. For each finding from last period, check it is absent from this period's data to confirm remediation.
5. Record the result in your review log.

## Limits
- Differences in names (a renamed group) look like a removal plus an addition.
- Group *membership* changes are not visible in scheme grants: export group membership separately.
- Compare like with like: the same permissions, the same projects, the same export method.

## References
- [Permission schemes API](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-permission-schemes/)

**Optional shortcut:** FirstTry Evidence keeps snapshot history and shows which access findings were resolved or are new since the previous assessment (count-level comparison for the rest).

---
*Disclosure: this guide is published by the makers of FirstTry Evidence, an optional Jira Cloud app that automates parts of these checks. Every step above works without it. Snippets were run against a Jira Cloud test site on 2026-12-02. Atlassian can change its APIs; check the linked reference.*
