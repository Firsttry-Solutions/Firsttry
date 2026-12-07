# Permission proposals (R68; proposals only, corrected from the official reference pages)

Status: PROPOSAL. Nothing here is requested, deployed or approved. `manifest.yml` is unchanged; `tests/ci/manifest_fingerprint.test.ts` fails on any manifest change until a decision is recorded. Current scopes: `read:jira-user`, `read:jira-work`, `storage:app`; no egress; no write. No write, delete, manage or administer scope is proposed anywhere in this file.

## Sources and limits
Read on 2026-12-07 from developer.atlassian.com (Jira Cloud platform REST API v3): Workflows, Workflow scheme project associations, Groups, License metrics, Application roles. The page text was acquired between 2026-09-12 and 2026-12-07 (acquisition date per page: groups 2026-12-07, workflows 2026-11-13, workflow scheme project associations 2026-11-11, application roles 2026-10-16, licence metrics 2026-09-12). The rendered reference hides the tail of long granular lists behind "Show more"; where that happens the list is marked INCOMPLETE and the remainder is UNVERIFIED (it must be read from the page in a browser, or from the OpenAPI file, before any request; the OpenAPI host was not reachable from this environment). Every page says each operation is "Exempt from app access rules" under the Data Security Policy. Whether a Forge manifest may declare granular scopes next to the existing classic `read:jira-*` scopes, and whether a granular scope alone satisfies an operation that lists a classic `manage:` scope as RECOMMENDED, is UNVERIFIED until a staging run.
Reading rule used below: each operation lists one RECOMMENDED classic scope and a set of granular scopes. The classic scope of every operation here except two is `manage:jira-configuration` or `manage:jira-project` (write-capable) and is REJECTED. Only the granular read scopes are proposed.

## Endpoint facts (complete scope sets as documented)
| Operation | Classic (recommended) | Granular (complete set as shown) | Permission needed | Paging | Restrictions and caveats |
|---|---|---|---|---|---|
| GET `/rest/api/3/workflows/search` | `manage:jira-configuration` | `read:workflow:jira` | Administer Jira (all workflows); or Administer projects and/or View (read-only) workflow for project-scoped ones | `startAt`, `maxResults`, `isLast`; filters `scope`, `projectId`, `isActive`, `queryString`, `expand` | Connect apps cannot use it; returns global and project workflows |
| GET `/rest/api/3/workflow/search` (Deprecated) | `manage:jira-project` | `read:group:jira`, `read:issue-security-level:jira`, `read:project-role:jira`, `read:screen:jira`, `read:status:jira` ... INCOMPLETE | Administer Jira | `startAt`, `maxResults` | Deprecated; classic workflows only, no next-gen workflows. Not proposed |
| GET `/rest/api/3/workflow/{workflowId}/projectUsages` | `manage:jira-configuration` | `read:project:jira`, `read:workflow:jira` | not stated on the rendered page (UNVERIFIED) | `nextPageToken`, `maxResults` | |
| GET `/rest/api/3/workflow/{workflowId}/workflowSchemes` | `manage:jira-configuration` | `read:workflow-scheme:jira`, `read:workflow:jira` | not stated (UNVERIFIED) | `nextPageToken`, `maxResults` | |
| GET `/rest/api/3/workflows/capabilities` | `manage:jira-configuration` | `read:workflow:jira` | Administer Jira (global-scoped) or Administer projects (project-scoped) | none | Connect apps cannot use it |
| List workflow history entries | `manage:jira-configuration` | `read:workflow:jira` | as workflows/search | | Stored workflow data expires after 60 days; nothing before 2025-10-30 |
| GET `/rest/api/3/workflowscheme/project` | `manage:jira-configuration` | `read:workflow-scheme:jira`, `read:workflow:jira`, `read:application-role:jira`, `read:avatar:jira`, `read:group:jira` ... INCOMPLETE | Administer Jira | `projectId[]` required | Team-managed and non-existent projects are ignored without any error; the Default Workflow Scheme has no id. Not proposed: its scope set is larger and unverified, the per-workflow routes above need fewer scopes |
| GET `/rest/api/3/group/member` | `manage:jira-configuration` | `read:group:jira`, `read:user:jira`, `read:avatar:jira` | Browse users and groups, or Administer Jira | `startAt`, `maxResults`, `includeInactiveUsers` | Usernames are not returned for privacy; response carries accountId, displayName, emailAddress |
| GET `/rest/api/3/group/bulk` (Experimental) | `read:jira-user` | `read:group:jira` | Browse users and groups | `startAt`, `maxResults` | Already used; covered by current classic scope |
| GET `/rest/api/3/groups/picker` | `read:jira-user` | `read:group:jira` | Browse projects, and Browse users and groups for non-exact queries | `maxResults` | Without the permission returns an empty list |
| GET `/rest/api/3/group` (Deprecated) | `read:jira-user` | `read:group:jira`, `read:user:jira`, `read:avatar:jira` | Browse users and groups, or Administer Jira | | Deprecated in favour of group/member |
| GET `/rest/api/3/instance/license` (Experimental) | `manage:jira-configuration` | `read:license:jira` | None | none | Experimental |
| GET `/rest/api/3/license/approximateLicenseCount` and `/product/{applicationKey}` (Experimental) | `manage:jira-configuration` | `read:license:jira` | Administer Jira | none | Cached with a 7-day lifecycle and may be stale; Connect apps cannot use them |
| GET `/rest/api/3/applicationrole` and `/{key}` | `manage:jira-configuration` | `read:application-role:jira` | Administer Jira | none | Connect apps cannot use them |

## Release packages (one consent event each)
A scope is only included when the first implemented function needs it. Each package is one MAJOR version: administrators consent once per package.

### Package 1: Workflow configuration (recommended first)
- Scopes added (minimum): `read:workflow:jira`, `read:workflow-scheme:jira`, `read:project:jira`.
- Route: `workflows/search` for the workflow list, `workflow/{id}/workflowSchemes` and `workflow/{id}/projectUsages` for the mapping to schemes and projects. This avoids `workflowscheme/project` and its unverified scope tail.
- Identity: as the invoking administrator (`asUser`), like the other administrator reads; the app identity cannot hold Administer Jira.
- Implements first: workflow inventory (names, scope, status counts, active flag), workflow to scheme to project impact, a workflow section in snapshots and the before/after report, and workflow clutter leads (workflows no scheme uses) labelled as leads. Not implemented and therefore not requested: transition-rule analysis, workflow editing, history use.
- Omissions to state in the product: team-managed projects (their workflows are project-scoped and may be returned only with project permissions), non-administrators see only workflows of projects they administer or may view, history older than 60 days is not available.
- Data class: CONFIGURATION. Workflow rules can name groups or users: only names, ids and counts of workflows, statuses and transitions are kept; rule conditions are not stored.
- Privacy assessment impact: none for personal data; add the three scopes to the data element table; the claims gate must re-run.
- Customer value: configuration inventory, impact and drift beyond access (requirement XP01, XP02, XP04, XP06). Competitor capability: the competitor register records Configuration Manager as comparing and deploying configuration and Optimizer as listing unused configuration; whether either reads workflows is not stated on the listing pages (UNVERIFIED), so no comparative claim is made.
- Exact manifest diff (permissions only; coordinator `forge lint` and the fingerprint update required):
```
 permissions:
   scopes:
     - read:jira-user
     - read:jira-work
     - storage:app
+    - read:workflow:jira
+    - read:workflow-scheme:jira
+    - read:project:jira
```

### Package 2: Licence and application access
- Scopes added: `read:license:jira`, `read:application-role:jira`.
- Implements first: licence counts and application-role context shown next to the account counts in the licence review candidates view, each stamped with its cache age (the count may be up to seven days old; experimental endpoints). Savings stay UNKNOWN because no price is read. Not implemented, not requested: any price, saving or forecast.
- Identity: invoking administrator (Administer Jira).
- Data class: CONFIGURATION (counts). Privacy impact: none.
- Customer value: replaces the stated unknown "seat counts" (XP08). Competitor capability: UNVERIFIED per listing.
- Manifest diff: add `- read:license:jira` and `- read:application-role:jira` (can ride with package 1 as one consent if the owner prefers a single event).

### Package 3: Group membership (NOT proposed now)
- Scopes if ever needed: `read:group:jira`, `read:user:jira`, `read:avatar:jira`.
- Why deferred: the current-scope route `GET /user/groups?accountId=` (classic `read:jira-user`) rebuilds per-group member counts with no consent event (see the next section). Request this package only if a stated customer need requires member lists or nested groups that the current route cannot give. It is the highest privacy impact (account identifiers, emails), so the privacy assessment and erasure design come first.

### Datasets from the earlier study not re-verified in this pass
Field contexts, screens and screen schemes, field configurations, issue type schemes, audit records and boards were studied from the same documentation earlier (private record `lane_b_feasibility.md`) but their pages were not re-read here, so their scope lists must be treated as UNVERIFIED and no manifest diff is offered. Audit records carry actor identifiers and are the next privacy-heavy candidate after group membership.

## Rollback and version class (all packages)
Adding scopes is a MAJOR version with per-site administrator consent (Forge versions documentation, read 2026-12-07); sites that do not consent stay on the previous major. Rollback is a new major without the scope; whether a granted scope can be withdrawn from an installed version is UNVERIFIED. Order: staging site first, read the operations as an administrator and as a non-administrator, record both in `tools/hosted_acceptance.mjs`, update the privacy assessment, run the claims gate, then one package at a time. None of this is requested here.

## Alternative with the current scope: group membership through `GET /user/groups`
Measured in the harness (`tests/runtime/acceptance/23_user_groups_membership.test.ts`, artifact `tests/support/scale/results/user_groups_capacity.json`, MEASURED_IN_HARNESS, not hosted):
| Class | Accounts (= calls) | Points (1 + 2 x groups per call) | Hours at an assumed 3,000 points/h | Hours at the documented 65,000 points/h default pool (tier unverified) |
|---|---|---|---|---|
| small | 50 | 352 | 0.1 | 0.01 |
| medium | 1,000 | 11,060 | 3.7 | 0.17 |
| large | 10,000 | 130,600 | 43.5 | 2.0 |
| xl | 50,000 | 653,000 | 217.7 | 10.1 |
Completeness: on the small site the rebuilt per-group member counts equal the ground truth exactly when every account is enumerated, and no account identifier is kept. Limits: direct membership only (nested groups are not expanded); only accounts the app can list are counted, so the result is only as complete as the accounts dataset (it must be COMPLETE, otherwise the counts are labelled partial); whether inactive accounts return their groups, and the per-call cost, are UNVERIFIED hosted; members cannot be listed by group without storing identifiers, which the product does not do.
Adequate for hygiene intelligence: yes for per-group member counts, empty-group leads (catalogue groups with zero counted members), large-group leads and drift of those counts; no for who is in a group, nested groups or access-path explanations. Cost at large and xl is comparable to the project-roles dataset, so it belongs in the resumable FULL collection or a separate resumable step, not a single call. No new dataset is built in this change; this is the recommendation.
