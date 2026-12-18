# Rollback permission variant for the field restore (R77): scope verification and impact

Status: VARIANT ONLY. NOT ACTIVATED, NOT REQUESTED, NOT IN ANY MAINLINE MANIFEST. Files: `variants/write-restore-field-rollback/manifest.write-restore-field-rollback.variant.yml` and `forgeTrashFieldPort.ts` (adapter, not wired). The automated rollback EXECUTION in the workflow is NOT implemented; only the permission variant and the adapter exist. Mainline `manifest.yml` keeps three scopes (a test pins it).

## 1. Endpoint and scope verification (fetched 2026-12-09, UTC)
Source A: Jira Cloud platform OpenAPI v3, https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json (HTTP 200, 2,535,600 bytes, `info.version` 1001.0.0-SNAPSHOT-e82c897d1065a0bb38977931bb0b8397a55cf28f). Source B: https://developer.atlassian.com/cloud/jira/platform/scopes-for-oauth-2-3LO-and-forge-apps/ (HTTP 200; scope names found verbatim). Source C: REST reference page https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-fields (via search extract).

| Operation | Verbatim scope lists in Source A (`x-atlassian-oauth2-scopes`) | Permission, responses | Status |
|---|---|---|---|
| `POST /rest/api/3/field/{id}/trash` (trashCustomField) | `manage:jira-configuration` (Current); `delete:field:jira` (Beta) | Administer Jira; 200, 400, 401, 403, 404; connect scope ADMIN | VERIFIED |
| `POST /rest/api/3/field/{id}/restore` (restoreCustomField) | `manage:jira-configuration` (Current); `write:field:jira` (Beta) | Administer Jira; 200 (NOT 204), 400, 401, 403, 404; ADMIN | VERIFIED (earlier doc said 204: corrected) |
| `DELETE /rest/api/3/field/{id}` (deleteCustomField) | `manage:jira-configuration`; `delete:field:jira` (Beta) | Administer Jira; 303 async (task), 400 (field locked, or used in an issue security scheme or a permission scheme), 404, 409 | VERIFIED |
| `GET /rest/api/3/field/search/trashed` | `read:jira-work` (Current); `read:field:jira`, `read:field-configuration:jira`, `read:user:jira` (Beta) | Administer Jira | VERIFIED |
| `GET /rest/api/3/field/search` | `read:jira-work`; `read:field:jira`, `read:field-configuration:jira` | Permission to access Jira | VERIFIED |
| `GET /rest/api/3/field/{fieldId}/context` | `manage:jira-configuration`; `read:field:jira`, `read:custom-field-contextual-configuration:jira` | | VERIFIED |
| `GET /rest/api/3/field/{fieldId}/association/project` | `read:jira-work`; `read:field:jira`, `read:field-configuration:jira` | Administer Jira | VERIFIED |
| `GET /rest/api/3/field/{fieldId}/screens` | `manage:jira-project`; `read:screen:jira`, `read:avatar:jira`, `read:project-category:jira`, `read:project:jira`, `read:screen-tab:jira` | Administer Jira | VERIFIED |

Source B description of the scope: `delete:field:jira` "Delete fields" / "Delete fields."; `write:field:jira` "Create and update fields". UNVERIFIED (still): that a Forge manifest accepts the Beta granular names without any classic scope; that `asUser` works with only these scopes; that the scope can later be withdrawn from an upgraded installation.

## 2. The variant
Scopes added to the mainline three: `write:field:jira` and nine granular reads for pre-change capture (`read:custom-field-contextual-configuration:jira`, `read:field-configuration:jira`, `read:field:jira`, `read:project-category:jira`, `read:project:jira`, `read:screen-tab:jira`, `read:screen:jira`, `read:user:jira`, `read:avatar:jira`) in the restore variant; the rollback variant adds `delete:field:jira`. Offline validation with the Forge manifest validator (`@forge/manifest` validate, scratch copy in the app directory): mainline, restore variant and rollback variant: `success=true errors=0 warnings=0`. Coordinator `forge lint` with the public app id: NOT run.

## 3. Impact
- Version class: adding scopes is a MAJOR Forge version; every site administrator must consent before it applies (https://developer.atlassian.com/platform/forge/versions/, read 2026-12-09, per the read-scope impact document). Sites that do not consent stay on the previous major without the capability.
- DANGER specific to this scope: `delete:field:jira` authorises BOTH move-to-trash and PERMANENT deletion (`DELETE /field/{id}`, which also removes the data). Atlassian provides no narrower scope. Inside the app only the adapter allowlist (exactly `POST /rest/api/3/field/customfield_N/trash`, test pinned) prevents a permanent delete; the consent screen cannot express that. Marketplace security review will see "delete fields". This is the main reason the rollback scope should be a separate, later owner decision and may be judged not worth its trust cost: the manual rollback (an administrator trashes the field in Jira) needs no scope.
- Also in scope for review: Marketplace listing, privacy policy and DPA ("can change and delete configuration"), security questionnaire, consent wording.
- Customer consent text (draft): "Allow FirstTry to restore custom fields from the trash and, if you ask it to undo a restore, to move the same fields back to the trash. FirstTry shows exactly which fields, needs a second administrator to approve, and cannot act on its own. This permission technically also covers deleting fields; FirstTry is built to use only the trash action."
- Rollback of the permission itself: ship a new major without the scope; withdrawal from an already upgraded installation is UNVERIFIED.

## 3a. Only the trash operation is ever called; the broader authority is a risk the OWNER must accept
- The adapter (`forgeTrashFieldPort.ts`) can express exactly one request: `POST /rest/api/3/field/customfield_<digits>/trash` as the invoking administrator. Its path allowlist refuses, BEFORE any request is made (error ROLLBACK_PATH_NOT_ALLOWED), every other path: `DELETE`-shaped `/field/{id}`, `/restore`, `/context`, other ids, traversal and query strings; there is no code path that sends another verb. Test: `tests/infra/enterprise/writeRestoreFieldVariant.r77.test.ts` (allowlist cases, call shape, source scan: no DELETE, PUT, PATCH, restore, body, fetch, asApp).
- That barrier is OUR code, not Jira's: the granted scope `delete:field:jira` ("Delete fields" per the Atlassian scope page) technically permits `DELETE /rest/api/3/field/{id}` (permanent) for the whole app. A defect, a dependency compromise or a malicious update in this app could delete fields permanently and no Atlassian control would stop it. Mitigations that exist: separate variant (never in the mainline manifest), major version with per-site administrator consent, the adapter allowlist, second-administrator approval, kill switch. Mitigations that do NOT exist: a narrower Atlassian scope, any technical limit at the platform.
- DECISION FOR THE OWNER (not taken here): accept this residual risk and its Marketplace security-review and customer-trust cost, or do not request the scope and keep the rollback manual (an administrator trashes the field in Jira; no scope is needed). Until the owner decides, the rollback variant is documentation and code only.

## 4. Not done
Workflow-level rollback execution (an approved, audited re-trash of exactly the verified restored items with read-back), resolver and UI for it, hosted proof. Owner decision required before any of it.
