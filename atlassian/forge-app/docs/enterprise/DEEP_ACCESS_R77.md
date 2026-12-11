# Deep effective access (R77 EFFCOV-DEEPER): one person and issue-level security

Two administrator-only, read-only, LICENSED (paid analysis; lapse class NEW_PAID_WORK, so a lapsed licence is refused with zero Jira calls) resolver keys, shown in the governance shell panel "Access of one person and issue-level security". Nothing is stored, nothing is written in Jira, no scope beyond the shipped `read:jira-user` / `read:jira-work`.

| Key | Request | What it answers |
|---|---|---|
| `ft_getPersonAccess_v1` | `{accountId, projectKey?}` | The groups Jira reports for ONE person (one live read as the invoking administrator) joined with the grant paths of the newest stored deep collection. Per project and permission: GRANTED (a stored grant path names a group of the person, anyone, or any logged-in user; the path is shown), NOT_ESTABLISHED (a grant exists for a class whose members are not stored), NO_GRANT_FOUND (never "no access"). |
| `ft_getGroupMembers_v1` | `{groupName}` | The members of ONE group (live, paged 50 per read, at most 10 reads = 500 members, 15 s budget, never stored; members are returned only as a 10-character hash reference, kind and active flag; no name, e-mail or account id, because the personal-data inventory pins the reachable set to three files) beside the stored grant paths whose holder is exactly that group. COMPLETE only when the last page was read; otherwise PARTIAL with how many were read and why it stopped. Groups inside groups are not exposed by the member listing and are not expanded. |
| `ft_getIssueSecurityOverview_v1` | `{keys?<=25}` or `{offset}` | Per project, the issue security levels visible to the reading administrator (live, at most 25 projects per call, 15 s budget). NONE_VISIBLE does not prove that no scheme exists. |

Rules the tests pin: the account identifier is validated (`^[A-Za-z0-9:_-]{1,128}$`), used for one read and never stored, logged or returned (only a 10-character hash reference); a refused, absent, rate-limited or malformed read is an explicit state, never an empty group list; the join is checked against an independent oracle in both directions; no live call is made without a stored collection to join; read paths are allowlisted (two GET patterns).

Not read: groups inside groups, app permissions, who is in a security level, which issues are secured, individual-user grants and project-role users (counted, never named). Hosted behaviour (the platform may refuse these two reads for some administrators) is UNVERIFIED; every refusal is shown as such.

Tests: `tests/infra/enterprise/deepAccessGroupMembers.test.ts`, `tests/runtime/acceptance/ws_group_members_path.test.ts`, `tests/domain/enterprise/access/personAccess.test.ts`, `tests/runtime/acceptance/ws_deep_access_path.test.ts`.
