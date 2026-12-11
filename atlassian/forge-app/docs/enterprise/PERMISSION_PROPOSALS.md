# Permission proposals (R68; proposals only, corrected from the official reference pages)

Status: PROPOSAL. Nothing here is requested, deployed or approved. `manifest.yml` is unchanged; `tests/ci/manifest_fingerprint.test.ts` fails on any manifest change until a decision is recorded. Current scopes: `read:jira-user`, `read:jira-work`, `storage:app`; no egress; no write. No write, delete, manage or administer scope is proposed anywhere in this file.

## Sources and limits
Read on 2026-12-07 from developer.atlassian.com (Jira Cloud platform REST API v3): Workflows, Workflow scheme project associations, Groups, License metrics, Application roles. The page text was acquired between 2026-09-12 and 2026-12-07 (acquisition date per page: groups 2026-12-07, workflows 2026-11-13, workflow scheme project associations 2026-11-11, application roles 2026-10-16, licence metrics 2026-09-12). The rendered reference hides the tail of long granular lists behind "Show more"; where that happens the list is marked INCOMPLETE and the remainder is UNVERIFIED (superseded for the endpoints in the table below by the machine-extracted OpenAPI scope sets). Every page says each operation is "Exempt from app access rules" under the Data Security Policy. Whether a Forge manifest may declare granular scopes next to the existing classic `read:jira-*` scopes, and whether a granular scope alone satisfies an operation that lists a classic `manage:` scope as RECOMMENDED, is UNVERIFIED until a staging run.
Reading rule used below: each operation lists one RECOMMENDED classic scope and a set of granular scopes. The classic scope of every operation here except two is `manage:jira-configuration` or `manage:jira-project` (write-capable) and is REJECTED. Only the granular read scopes are proposed.

## Endpoint scope sets (machine-extracted from the official OpenAPI v3 document)
Source (V): `https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json`, spec 1001.0.0-SNAPSHOT-63fefbc9da6c9245a85fdfca56684b1509b2449a, fetched by the coordinator on 2026-12-07 and kept in the private record `openapi_scopes_extract.md` (43 GET endpoints). Each endpoint lists alternative scope SETS (`x-atlassian-oauth2-scopes`): the classic set (state Current) and the granular set (state Beta). **All scopes inside one set are required together.** A column below therefore shows the complete granular set, not a menu. Where an endpoint's classic scope is a `manage:*` scope the classic set is REJECTED here (write-capable); only granular read sets are proposed. The last column is the connect/classic access class the spec states (`INACCESSIBLE` means a Connect app cannot call it; whether the same holds for Forge is UNVERIFIED).

| Endpoint | Operation | Classic set | Granular set (Beta, complete) | Flag | Access class |
|---|---|---|---|---|---|
| GET `/rest/api/3/workflow/search` | Get workflows paginated | `manage:jira-project` (REJECTED: write-capable) | `read:group:jira`, `read:issue-security-level:jira`, `read:project-role:jira`, `read:screen:jira`, `read:status:jira`, `read:user:jira`, `read:workflow:jira`, `read:webhook:jira`, `read:avatar:jira`, `read:project-category:jira`, `read:project:jira` | deprecated | ADMIN |
| GET `/rest/api/3/workflowscheme` | Get all workflow schemes | `manage:jira-configuration` (REJECTED: write-capable) | `read:workflow-scheme:jira`, `read:application-role:jira`, `read:avatar:jira`, `read:group:jira`, `read:issue-type:jira`, `read:project-category:jira`, `read:project:jira`, `read:user:jira` | stable | ADMIN |
| GET `/rest/api/3/workflowscheme/project` | Get workflow scheme project associations | `manage:jira-configuration` (REJECTED: write-capable) | `read:workflow-scheme:jira`, `read:workflow:jira`, `read:application-role:jira`, `read:avatar:jira`, `read:group:jira`, `read:issue-type:jira`, `read:project-category:jira`, `read:project:jira`, `read:user:jira` | stable | ADMIN |
| GET `/rest/api/3/workflowscheme/{id}` | Get workflow scheme | `manage:jira-configuration` (REJECTED: write-capable) | `read:workflow-scheme:jira`, `read:application-role:jira`, `read:avatar:jira`, `read:group:jira`, `read:issue-type:jira`, `read:project-category:jira`, `read:project:jira`, `read:user:jira` | stable | ADMIN |
| GET `/rest/api/3/screens` | Get screens | `manage:jira-project` (REJECTED: write-capable) | `read:project:jira`, `read:screen:jira`, `read:avatar:jira`, `read:project-category:jira` | stable | ADMIN |
| GET `/rest/api/3/screens/{screenId}/tabs` | Get all screen tabs | `manage:jira-project` (REJECTED: write-capable) | `read:screen-tab:jira` | stable | ADMIN |
| GET `/rest/api/3/screenscheme` | Get screen schemes | `manage:jira-project` (REJECTED: write-capable) | `read:screen-scheme:jira`, `read:issue-type-screen-scheme:jira` | stable | ADMIN |
| GET `/rest/api/3/issuetypescreenscheme` | Get issue type screen schemes | `manage:jira-configuration` (REJECTED: write-capable) | `read:issue-type-screen-scheme:jira` | stable | ADMIN |
| GET `/rest/api/3/issuetypescreenscheme/mapping` | Get issue type screen scheme items | `manage:jira-configuration` (REJECTED: write-capable) | `read:issue-type-screen-scheme:jira` | stable | ADMIN |
| GET `/rest/api/3/issuetypescreenscheme/project` | Get issue type screen schemes for projects | `manage:jira-configuration` (REJECTED: write-capable) | `read:issue-type-screen-scheme:jira` | stable | ADMIN |
| GET `/rest/api/3/issuetypescheme` | Get all issue type schemes | `manage:jira-configuration` (REJECTED: write-capable) | `read:issue-type-scheme:jira` | stable | ADMIN |
| GET `/rest/api/3/issuetypescheme/mapping` | Get issue type scheme items | `manage:jira-configuration` (REJECTED: write-capable) | `read:issue-type-scheme:jira` | stable | ADMIN |
| GET `/rest/api/3/issuetypescheme/project` | Get issue type schemes for projects | `manage:jira-configuration` (REJECTED: write-capable) | `read:issue-type-scheme:jira` | stable | ADMIN |
| GET `/rest/api/3/auditing/record` | Get audit records | `manage:jira-configuration` (REJECTED: write-capable) | `read:audit-log:jira`, `read:user:jira` | stable | READ |
| GET `/rest/api/3/notificationscheme` | Get notification schemes paginated | `manage:jira-configuration` (REJECTED: write-capable) | `read:field:jira`, `read:notification-scheme:jira`, `read:project:jira`, `read:project-role:jira`, `read:user:jira`, `read:avatar:jira`, `read:group:jira`, `read:project-category:jira`, `read:field-configuration:jira` | stable | ADMIN |
| GET `/rest/api/3/notificationscheme/project` | Get projects using notification schemes paginated | `manage:jira-configuration` (REJECTED: write-capable) | `read:notification-scheme:jira`, `read:project:jira` | stable | ADMIN |
| GET `/rest/api/3/notificationscheme/{id}` | Get notification scheme | `manage:jira-configuration` (REJECTED: write-capable) | `read:field:jira`, `read:notification-scheme:jira`, `read:project:jira`, `read:project-role:jira`, `read:user:jira`, `read:avatar:jira`, `read:field-configuration:jira`, `read:group:jira`, `read:project-category:jira` | stable | ADMIN |
| GET `/rest/api/3/fieldconfiguration` | Get all field configurations | `manage:jira-configuration` (REJECTED: write-capable) | `read:field-configuration:jira` | deprecated | ADMIN |
| GET `/rest/api/3/fieldconfigurationscheme` | Get all field configuration schemes | `manage:jira-configuration` (REJECTED: write-capable) | `read:field-configuration-scheme:jira` | deprecated | ADMIN |
| GET `/rest/api/3/fieldconfigurationscheme/mapping` | Get field configuration issue type items | `manage:jira-configuration` (REJECTED: write-capable) | `read:field-configuration-scheme:jira` | deprecated | ADMIN |
| GET `/rest/api/3/fieldconfigurationscheme/project` | Get field configuration schemes for projects | `manage:jira-configuration` (REJECTED: write-capable) | `read:field-configuration-scheme:jira` | deprecated | ADMIN |
| GET `/rest/api/3/field/{fieldId}/context` | Get custom field contexts | `manage:jira-configuration` (REJECTED: write-capable) | `read:field:jira`, `read:custom-field-contextual-configuration:jira` | stable | READ |
| GET `/rest/api/3/field/{fieldId}/context/projectmapping` | Get project mappings for custom field context | `manage:jira-configuration` (REJECTED: write-capable) | `read:field:jira` | stable | READ |
| GET `/rest/api/3/field/{fieldId}/context/{contextId}/option` | Get custom field options (context) | `manage:jira-configuration` (REJECTED: write-capable) | `read:field.option:jira` | stable | READ |
| GET `/rest/api/3/role` | Get all project roles | `manage:jira-configuration` (REJECTED: write-capable) | `read:user:jira`, `read:group:jira`, `read:project-role:jira`, `read:project:jira`, `read:avatar:jira`, `read:project-category:jira` | stable | ADMIN |
| GET `/rest/api/3/configuration` | Get global settings | `read:jira-user` (already held) | `read:instance-configuration:jira`, `read:issue.time-tracking:jira` | stable | READ |
| GET `/rest/api/3/group/member` | Get users from group | `manage:jira-configuration` (REJECTED: write-capable) | `read:group:jira`, `read:user:jira`, `read:avatar:jira` | stable | ADMIN |
| GET `/rest/api/3/group/bulk` | Bulk get groups | `read:jira-user` (already held) | `read:group:jira` | EXPERIMENTAL | ADMIN |
| GET `/rest/api/3/user/groups` | Get user groups | `read:jira-user` (already held) | `read:group:jira` | stable | READ |
| GET `/rest/api/3/applicationrole` | Get all application roles | `manage:jira-configuration` (REJECTED: write-capable) | `read:application-role:jira` | stable | INACCESSIBLE |
| GET `/rest/api/3/instance/license` | Get license | `manage:jira-configuration` (REJECTED: write-capable) | `read:license:jira` | EXPERIMENTAL | READ |
| GET `/rest/api/3/license/approximateLicenseCount` | Get approximate license count | `manage:jira-configuration` (REJECTED: write-capable) | `read:license:jira` | EXPERIMENTAL | INACCESSIBLE |
| GET `/rest/api/3/permissionscheme` | Get all permission schemes | `read:jira-work` (already held) | `read:application-role:jira`, `read:field:jira`, `read:group:jira`, `read:permission-scheme:jira`, `read:permission:jira`, `read:project-role:jira`, `read:user:jira`, `read:avatar:jira`, `read:project-category:jira`, `read:project:jira` | stable | READ |
| GET `/rest/api/3/project/{projectKeyOrId}/permissionscheme` | Get assigned permission scheme | `read:jira-work` (already held) | `read:application-role:jira`, `read:field:jira`, `read:group:jira`, `read:permission-scheme:jira`, `read:permission:jira`, `read:project-role:jira`, `read:user:jira`, `read:avatar:jira`, `read:project-category:jira`, `read:project:jira` | stable | READ |
| GET `/rest/api/3/project/{projectIdOrKey}/role` | Get project roles for project | `read:jira-work` (already held) | `read:project-role:jira` | stable | READ |
| GET `/rest/api/3/project/{projectIdOrKey}/role/{id}` | Get project role for project | `read:jira-work` (already held) | `read:user:jira`, `read:group:jira`, `read:project-role:jira`, `read:project:jira`, `read:avatar:jira`, `read:project-category:jira` | stable | READ |
| GET `/rest/api/3/field/search` | Get fields paginated | `read:jira-work` (already held) | `read:field:jira`, `read:field-configuration:jira` | stable | NONE |
| GET `/rest/api/3/filter/search` | Search for filters | `read:jira-work` (already held) | `read:filter:jira`, `read:group:jira`, `read:project:jira`, `read:project-role:jira`, `read:user:jira`, `read:jql:jira`, `read:application-role:jira`, `read:avatar:jira`, `read:issue-type-hierarchy:jira` | stable | READ |
| GET `/rest/api/3/dashboard` | Get all dashboards | `read:jira-work` (already held) | `read:dashboard:jira`, `read:group:jira`, `read:project:jira`, `read:project-role:jira`, `read:user:jira`, `read:application-role:jira`, `read:avatar:jira`, `read:issue-type-hierarchy:jira`, `read:issue-type:jira`, `read:project-category:jira`, `read:project-version:jira`, `read:project.component:jira` | stable | READ |
| GET `/rest/api/3/issuetype` | Get all issue types for user | `read:jira-work` (already held) | `read:issue-type:jira`, `read:avatar:jira`, `read:project-category:jira`, `read:project:jira` | stable | READ |
| GET `/rest/api/3/project/search` | Get projects paginated | `read:jira-work` (already held) | `read:issue-type:jira`, `read:project:jira`, `read:project.property:jira`, `read:user:jira`, `read:application-role:jira`, `read:avatar:jira`, `read:group:jira`, `read:issue-type-hierarchy:jira`, `read:project-category:jira`, `read:project-version:jira`, `read:project.component:jira` | stable | READ |
| GET `/rest/api/3/statuses/search` | Search statuses paginated | `manage:jira-configuration` (REJECTED: write-capable) | `read:workflow:jira` | stable | INACCESSIBLE |
| GET `/rest/api/3/issuesecurityschemes` | Get issue security schemes | `manage:jira-project` (REJECTED: write-capable) | `read:issue-security-level:jira`, `read:issue-security-scheme:jira` | stable | PROJECT_ADMIN |

Not in the extract (kept from the earlier reading of the reference pages, 2026-12-07, and still marked as such): `GET /workflows/search` (granular `read:workflow:jira`; Administer Jira or project-scoped permissions; `startAt`, `maxResults`, `isLast`; Connect apps cannot use it), `GET /workflow/{workflowId}/projectUsages` (`read:project:jira`, `read:workflow:jira`), `GET /workflow/{workflowId}/workflowSchemes` (`read:workflow-scheme:jira`, `read:workflow:jira`), `GET /workflows/capabilities` and workflow history (`read:workflow:jira`; stored history expires after 60 days). Their permission text and paging are from the rendered pages; their scope sets are not machine-verified. Boards (Jira Software Agile API) are not in this specification and stay UNVERIFIED: no scope is asserted. Beta: every granular set above is state Beta, so Atlassian may change it; each request must be re-checked against the spec at the time. Experimental (flag column): `group/bulk` (already used with `read:jira-user`), `instance/license`, `license/approximateLicenseCount`. Deprecated: `workflow/search`, `fieldconfiguration*` and `fieldconfigurationscheme*` (replaced by field schemes, not proposed).

Already reachable with the held scopes (no consent event): `permissionscheme`, `project/{key}/permissionscheme`, `project/{key}/role` and `/role/{id}`, `field/search`, `filter/search`, `dashboard`, `issuetype`, `project/search` (classic `read:jira-work`), and `configuration` (global settings, classic `read:jira-user`), `group/bulk`, `user/groups` (classic `read:jira-user`).

## Release packages (one consent event each; granular read-only; unions computed from the table)
A scope is only included when the first implemented function needs it. Each package is one MAJOR version (administrators consent once per package). Unions are the distinct granular scopes of every endpoint the package calls, because all scopes of a set are required together. Whether a Forge manifest accepts these granular scopes without the classic `manage:*` scope, and whether the call works `asUser` with them, is UNVERIFIED until a staging run.

| Package | Endpoints called | Union of new scopes | Count |
|---|---|---|---|
| 1 Workflow | `workflows/search`, `workflow/{id}/workflowSchemes`, `workflow/{id}/projectUsages`, `statuses/search` | `read:workflow:jira`, `read:workflow-scheme:jira`, `read:project:jira` | 3 |
| 2 Licence | `instance/license` (experimental), `license/approximateLicenseCount` (experimental), `applicationrole` | `read:license:jira`, `read:application-role:jira` | 2 |
| 3 Group membership (deferred) | `group/member` | `read:group:jira`, `read:user:jira`, `read:avatar:jira` | 3 |
| 4 Configuration schemes | `screens`, `screens/{id}/tabs`, `screenscheme`, `issuetypescreenscheme` (+`/mapping`, `/project`), `issuetypescheme` (+`/mapping`, `/project`), `field/{id}/context`, `.../projectmapping`, `.../option` | `read:project:jira`, `read:screen:jira`, `read:avatar:jira`, `read:project-category:jira`, `read:screen-tab:jira`, `read:screen-scheme:jira`, `read:issue-type-screen-scheme:jira`, `read:issue-type-scheme:jira`, `read:field:jira`, `read:custom-field-contextual-configuration:jira`, `read:field.option:jira` | 11 (10 new if package 1 is held: `read:project:jira` is shared) |
| 4b Notification and roles (optional extension of 4) | `notificationscheme` (+`/project`, `/{id}`), `role` | adds `read:notification-scheme:jira`, `read:project-role:jira`, `read:user:jira`, `read:group:jira`, `read:field-configuration:jira` | 5 (`read:user`, `read:group` carry person and group names: privacy review first) |
| 5 Audit records (deferred, privacy-heavy) | `auditing/record` | `read:audit-log:jira`, `read:user:jira` | 2 (1 new if 4b or 3 is held) |

Distinct granular scopes across all packages: 21 (`read:workflow`, `read:workflow-scheme`, `read:project`, `read:license`, `read:application-role`, `read:group`, `read:user`, `read:avatar`, `read:screen`, `read:project-category`, `read:screen-tab`, `read:screen-scheme`, `read:issue-type-screen-scheme`, `read:issue-type-scheme`, `read:field`, `read:custom-field-contextual-configuration`, `read:field.option`, `read:notification-scheme`, `read:project-role`, `read:field-configuration`, `read:audit-log`, each with the `:jira` suffix). Not proposed: `issuesecurityschemes` (`read:issue-security-level:jira`, `read:issue-security-scheme:jira`), the deprecated field configuration endpoints, and `workflowscheme` and `workflowscheme/project` (their sets add `read:user`, `read:group`, `read:application-role`, `read:avatar`, `read:issue-type`, `read:project-category` for no function the per-workflow routes lack; nine scopes against three).

### Package 1: Workflow configuration (recommended first)
- Scopes added (minimum): `read:workflow:jira`, `read:workflow-scheme:jira`, `read:project:jira`.
- Route: `workflows/search` for the workflow list, `workflow/{id}/workflowSchemes` and `workflow/{id}/projectUsages` for the mapping to schemes and projects. This avoids `workflowscheme/project` and its nine-scope set.
- Identity: as the invoking administrator (`asUser`), like the other administrator reads; the app identity cannot hold Administer Jira.
- Implements first: workflow inventory (names, scope, status counts, active flag), workflow to scheme to project impact, a workflow section in snapshots and the before/after report, and workflow clutter leads (workflows no scheme uses) labelled as leads. Not implemented and therefore not requested: transition-rule analysis, workflow editing, history use.
- Omissions to state in the product: team-managed projects, non-administrators see only workflows of projects they administer or may view, history older than 60 days is not available.
- Data class: CONFIGURATION. Workflow rules can name groups or users: only names, ids and counts are kept; rule conditions are not stored.
- Privacy assessment impact: none for personal data; add the three scopes to the data element table; the claims gate must re-run.
- Customer value: configuration inventory, impact and drift beyond access (XP01, XP02, XP04, XP06). Competitor capability: not stated on the listing pages (UNVERIFIED); no comparative claim.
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
- Implements first: licence counts and application-role context next to the account counts in the licence review candidates view, each stamped with its cache age (up to seven days; experimental endpoints). Savings stay UNKNOWN (no price is read).
- Identity: invoking administrator (Administer Jira). Data class: CONFIGURATION (counts). Privacy impact: none.
- Customer value: replaces the stated unknown "seat counts" (XP08). Competitor capability: UNVERIFIED.
- Exact manifest diff:
```
+    - read:license:jira
+    - read:application-role:jira
```
It can ride with package 1 as one consent event (then the union is 5 scopes).

### Package 3: Group membership (NOT proposed now)
- Scopes if ever needed: `read:group:jira`, `read:user:jira`, `read:avatar:jira`.
- Why deferred: the current-scope route `GET /user/groups?accountId=` (classic `read:jira-user`) rebuilds per-group member counts with no consent event (see the last section). Request this package only if a stated customer need requires member lists or nested groups that route cannot give. Highest privacy impact (account identifiers, emails): privacy assessment and erasure design first.
- Exact manifest diff (if ever approved): `+ read:group:jira`, `+ read:user:jira`, `+ read:avatar:jira`.

### Package 4: Configuration schemes (screens, screen schemes, issue type screen schemes, issue type schemes, field contexts and options)
- Scopes added (union, 11): `read:project:jira`, `read:screen:jira`, `read:avatar:jira`, `read:project-category:jira`, `read:screen-tab:jira`, `read:screen-scheme:jira`, `read:issue-type-screen-scheme:jira`, `read:issue-type-scheme:jira`, `read:field:jira`, `read:custom-field-contextual-configuration:jira`, `read:field.option:jira`.
- Implements first (not built, not requested): sections of the inventory for screens, screen schemes, issue type screen schemes, issue type schemes and field contexts, replacing the UNKNOWN rows in the documentation and before/after report; field context to project and issue type mapping to turn the "contexts" count into a mapping. Contexts of a field are listed per field (one call per field plus paging): cost to be measured in the harness before a request.
- Identity: invoking administrator. Data class: CONFIGURATION (names, ids, counts). `read:avatar` is required by the screens set but no avatar is stored. Privacy impact: none for personal data.
- Exact manifest diff:
```
+    - read:project:jira            (shared with package 1)
+    - read:screen:jira
+    - read:avatar:jira
+    - read:project-category:jira
+    - read:screen-tab:jira
+    - read:screen-scheme:jira
+    - read:issue-type-screen-scheme:jira
+    - read:issue-type-scheme:jira
+    - read:field:jira
+    - read:custom-field-contextual-configuration:jira
+    - read:field.option:jira
```
- Extension 4b (separate decision): `read:notification-scheme:jira`, `read:project-role:jira`, `read:user:jira`, `read:group:jira`, `read:field-configuration:jira` for notification schemes and the global role list; `read:user` and `read:group` mean person and group names can appear in responses, so the privacy design must say they are not stored.

### Package 5: Audit records (NOT proposed now)
- Scopes: `read:audit-log:jira`, `read:user:jira`. The records carry actor identifiers; storing none and only counting by category would be the design. Needs the privacy assessment first.

### Not read (kept honest)
Boards and sprints (Jira Software Agile API, not in the specification): UNVERIFIED, no scope asserted. Permission text, paging and restrictions of the endpoints in the table were not extracted (the specification extract holds scope sets only); the earlier reading of the reference pages covers workflows and groups.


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
