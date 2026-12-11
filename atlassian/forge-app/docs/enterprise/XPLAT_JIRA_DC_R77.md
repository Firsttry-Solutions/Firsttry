# Second-platform read adapter: Jira Data Center (R77) - PROTOTYPE, fake fixtures only

Status: LOCAL_PROVEN over invented fixtures. No deployment, no real instance, no credential, no network, no customer data. The shipped `manifest.yml` is unchanged (read-only `read:jira-user`, `read:jira-work`, `storage:app`; no module or scope added) and nothing under `src/` outside `src/domain/platform/` imports the adapter (both asserted by tests). No platform support is claimed.

## Why this target
The repository already carries prototype adapters behind the neutral ports for Azure DevOps and Confluence Cloud (and GitHub, GitLab, Bitbucket, Entra ID, JSM, Microsoft 365), but each has been exercised only with its own tests; only Azure DevOps and Confluence ran through the evidence-pack path. Jira Data Center was chosen as the next one because the product objective (track F, migration) names Data Center as a source, it is the closest relative of the shipping Jira model (so it shows how much of the contracts is genuinely platform-neutral), and it differs where it matters: users are identified by a user KEY (there is no account id), groups by NAME (there is no group id), the group member list is offset paged with an `isLast` flag, and the project list is a single unpaged array.

## What was added (and what was not changed)
- `src/domain/platform/adapters/jiraDataCenter.ts`: `JiraDataCenterAdapter` implementing the existing `CollectionAdapter` over the existing read-only `ReadTransport`, using the existing shared bounded paging (`collectPages`), pseudonymisation, evidence and coverage vocabulary. It imports only `../collect` and `../contracts`.
- `src/domain/platform/contracts.ts`: ONE additive change, the platform id literal `JIRA_DATA_CENTER` in `PLATFORM_IDS`. This is the only edit to existing domain code. The collection engine, access summary, evidence records, pack bridge, evidence-pack builder and the offline verifier are byte-for-byte unchanged (tests run the real builder and the unchanged verifier).
- Tests and fixtures only otherwise: `tests/domain/platform/jiraDataCenter.test.ts`, `tests/support/platform/jiraDcFixtures.mts`, and a bridge-options helper in `tests/support/platform/packFromBridge.mts`.

## What it reads (INFERRED, UNVERIFIED)
The endpoint shapes below are as recalled by the author from the Data Center REST reference. The vendor documentation could not be re-fetched in this environment and no instance was called, so every row is INFERRED and the capability descriptor carries no DOCUMENTED claim.

| Dataset | Request (GET only) | Mapped to |
|---|---|---|
| projects | `/rest/api/2/project` (array) | CONTAINER `jiradc.project` |
| permission schemes | `/rest/api/2/permissionscheme?expand=permissions` | grants (holder type + parameter + permission) |
| project to scheme | `/rest/api/2/project/{key}/permissionscheme` (one read per project) | joins grants to projects |
| groups | `/rest/api/2/groups/picker` | GROUP `jiradc.group` (id = name) |
| members | `/rest/api/2/group/member?groupname=...` (offset, `isLast`) | principals (pseudonym of the user key) and memberships |

Holder mapping: `anyone` becomes PUBLIC, an application-role holder with no parameter becomes AUTHENTICATED_ANY, `group` becomes GROUP, `projectRole` becomes ROLE, `user` becomes a pseudonymised DIRECT principal, and reporter / assignee / lead style holders become DYNAMIC (never expanded to people). An unknown holder type or permission name is skipped and disclosed.

## Supported
Read-only collection of the above, with: complete-or-PARTIAL paging (a missing `isLast`, a non-advancing offset, an empty non-last page, a loop, an oversized page and a record flood never give COMPLETE); 401/403/404/429/5xx and thrown transport errors contained with fixed diagnostic codes; no names, e-mail addresses, usernames, user keys or avatar links in the output; the same facts feed the access summary, the finding in the bridge (direct user grants) and the existing evidence pack, which the unchanged offline verifier accepts (and rejects after a one-byte edit).

## Unsupported, UNKNOWN or limited (honest list)
- Overall coverage is deliberately UNKNOWN: project role ACTORS are not expanded and the audit log is not read (`NOT_EVALUATED`).
- A direct `user` holder names a user by username or by key (UNVERIFIED which). The adapter resolves it to a known group member by key or username; a holder that matches no read member keeps its own pseudonym, and principals are PARTIAL (`DIRECT_HOLDER_UNRESOLVED`). Without a user lookup, one person can therefore appear under two pseudonyms in that case.
- Group identity is the group name, which can be renamed: a rename looks like a different group across collections.
- Nested groups, issue-level security, global permissions, notification schemes, workflows and any configuration other than project permission grants are not read. Effective access is not computed.
- The group picker is a search endpoint; whether it can be used as a complete group list (and its result cap) is UNVERIFIED, so group completeness is only as good as what the response states.
- Authentication, base URL, TLS, rate limiting and licence differences of a real instance are not modelled: a host would have to inject a transport; no such host exists and none is built.
- The evidence-pack schema is still Jira-shaped (containers fill the "project" slots): the pack proves integrity of the carried data, not fidelity of Data Center semantics. A neutral pack schema remains the open increment recorded in `CROSS_PLATFORM_CONTRACTS_R77.md`.
- Migration from Data Center to Cloud is not implemented here; per-site identifiers and mapped identities are never treated as equivalent by name.
