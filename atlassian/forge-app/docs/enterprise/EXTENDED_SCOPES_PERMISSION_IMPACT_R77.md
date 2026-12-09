# Extended read scopes: permission impact, consent text, rollback (R77)

Status: VARIANT, NOT DEPLOYED, NOT REQUESTED. This document and the manifest diff exist only on branch `dev/r77-scopes-manifest`. `manifest.yml` on `dev/r77-scopes` and on every release line keeps three scopes. Nothing here enables a permission; every dataset is behind a default-OFF flag and checks its scope at runtime. Builds on `PERMISSION_PROPOSALS.md` (R68 packages) and `WRITE_CAPABILITIES_DESIGN_R77.md` (writes are NOT part of this variant).

## Sources (DOCUMENTED) and what is not verified
- Scope sets: `x-atlassian-oauth2-scopes` of the official Jira Cloud OpenAPI v3, spec 1001.0.0-SNAPSHOT-63fefbc9, https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json (read 2026-12-09). The page https://developer.atlassian.com/cloud/jira/platform/scopes-for-oauth-2-3LO-and-forge-apps/ lists scope names and descriptions but no endpoint mapping.
- Version class: https://developer.atlassian.com/platform/forge/versions/ (read 2026-12-09): adding, swapping or removing OAuth scopes is a MAJOR version; "a new major version won't be applied to a site until its admin consents to the upgrade"; minor upgrades need no consent.
- UNVERIFIED until a staging run: that Forge accepts the Beta granular scopes without a classic `manage:*` scope; that each call works as the invoking administrator (`asUser`) with only the granular set; that `read:user:jira` / `read:avatar:jira` (required by the documented sets) return no more person data than the normalisers drop; the page-size maximum of each endpoint; Jira audit-log retention and which events Jira records (support.atlassian.com is not reachable from this session).

## Manifest diff (scopes only; 19 added)
```
 permissions:
   scopes:
     - read:jira-user
     - read:jira-work
     - storage:app
+    - read:application-role:jira
+    - read:audit-log:jira
+    - read:avatar:jira
+    - read:custom-field-contextual-configuration:jira
+    - read:field-configuration:jira
+    - read:field:jira
+    - read:group:jira
+    - read:issue-type-scheme:jira
+    - read:issue-type-screen-scheme:jira
+    - read:issue-type:jira
+    - read:notification-scheme:jira
+    - read:project-category:jira
+    - read:project-role:jira
+    - read:project:jira
+    - read:screen-scheme:jira
+    - read:screen:jira
+    - read:user:jira
+    - read:workflow-scheme:jira
+    - read:workflow:jira
```
Dependent artifacts regenerated on the variant only: `docs/enterprise/MANIFEST_FINGERPRINT.json`, `audit/policy_baseline/scopes.json`, `src/security/scopeAllowlist.ts`, `src/security/scopeRationale.ts`, the two CI tests that pin the scope list, and the generated traceability matrix. No `external` (egress) entry, no function, no module is added. `forge lint` with the public app id is a coordinator step and has NOT been run (R68 gate).
Not included on purpose: `read:license:jira` (experimental endpoint, cached up to 7 days), `read:field.option:jira` (field options not collected yet), every `write:*` and `delete:*` scope, and every classic `manage:*` scope.

## Impact table (per dataset; minimum granular set, documented endpoint)
| Dataset | Endpoint | Granular scopes (all required together) | Classic alternative (REJECTED, write-capable) | Person data in response -> handling | Egress |
|---|---|---|---|---|---|
| Workflows | `GET /rest/api/3/workflows/search` | `read:workflow:jira` | `manage:jira-configuration` | rules may name users/groups -> only names and counts kept | none |
| Workflow schemes | `GET /rest/api/3/workflowscheme` | `read:workflow-scheme:jira`, `read:application-role:jira`, `read:avatar:jira`, `read:group:jira`, `read:issue-type:jira`, `read:project-category:jira`, `read:project:jira`, `read:user:jira` | `manage:jira-configuration` | `lastModifiedUser` -> dropped | none |
| Issue type schemes | `GET /rest/api/3/issuetypescheme` | `read:issue-type-scheme:jira` | `manage:jira-configuration` | none | none |
| Screens | `GET /rest/api/3/screens` | `read:project:jira`, `read:screen:jira`, `read:avatar:jira`, `read:project-category:jira` | `manage:jira-project` | none | none |
| Screen schemes | `GET /rest/api/3/screenscheme` | `read:screen-scheme:jira`, `read:issue-type-screen-scheme:jira` | `manage:jira-project` | none | none |
| Field contexts | `GET /rest/api/3/field/{id}/context` | `read:field:jira`, `read:custom-field-contextual-configuration:jira` | `manage:jira-configuration` | none | none |
| Notification schemes | `GET /rest/api/3/notificationscheme` | `read:field:jira`, `read:notification-scheme:jira`, `read:project:jira`, `read:project-role:jira`, `read:user:jira`, `read:avatar:jira`, `read:group:jira`, `read:project-category:jira`, `read:field-configuration:jira` | `manage:jira-configuration` | recipients (users, groups, e-mail) -> dropped, event count only | none |
| Licence / application roles | `GET /rest/api/3/applicationrole` | `read:application-role:jira` | `manage:jira-configuration` | group names/members -> dropped; seats and counts kept | none |
| Group member counts | `GET /rest/api/3/group/member?groupId=` (`maxResults=1`) | `read:group:jira`, `read:user:jira`, `read:avatar:jira` | `manage:jira-configuration` | member list in the response is never read; only `total` kept | none |
| Audit records | `GET /rest/api/3/auditing/record` | `read:audit-log:jira`, `read:user:jira` | `manage:jira-configuration` | author id, name, address, object names, changed values -> dropped; author kept only as a per-install pseudonym | none |

Distinct new scopes: 19 (several are required by the documented sets only because the response schema embeds users, groups, projects or avatars; the app stores none of that). Collection framework additions: one plan entry per dataset (`extendedDatasets.ts`: endpoint, paging, page and storage caps, fan-out cap 200), a bounded read-only collector (`extendedDatasetCollector.ts`), the audit-record source with an incremental watermark and the new storage family `AUDIT_RECORD` (registered in the key, erasure, export, cost, retention, run-key and privacy inventories). Nothing is wired to a resolver, trigger or consumer.

## Audit-record API facts (official OpenAPI v3; "Permissions" text of the operation)
- `GET /rest/api/3/auditing/record`. Permission: Administer Jira global permission. Classic scope `manage:jira-configuration`; granular `read:audit-log:jira`, `read:user:jira`. Connect scope classification READ.
- Parameters: `offset` (default 0), `limit` (default 1000; no maximum is stated in the specification), `filter` (space-separated strings matched against summary, category, eventSource, objectItem name/parentName/typeName, changedValues, remoteAddress), `from`, `to` (inclusive date-times). There are NO `projectIds` / `userIds` parameters in this specification.
- Response: `{ offset, limit, total, records[] }`; record = `id` (integer), `summary`, `category`, `eventSource`, `created`, `description`, `authorKey` (deprecated), `authorAccountId`, `remoteAddress`, `objectItem{id,name,typeName,parentId,parentName}`, `associatedItems[]`, `changedValues[{fieldName,changedFrom,changedTo}]`. `total` is described as "the total number of audit items returned" (ambiguous: the collector stops on an empty page or `total`).
- Actor: the call needs the Administer Jira permission of whoever makes it. `asUser` therefore works only when the invoking person is an administrator; the app identity (`asApp`) is not an administrator, so a scheduled or queue call cannot be assumed to be permitted: UNVERIFIED hosted. The source reports NOT_PERMITTED on 403 and never an empty window.
- Rate limits: not stated for this endpoint; the app's quota governor and Retry-After handling apply (429 pauses, watermark untouched).
- Retention of the audit log on Jira plans (180 days is commonly cited) and the list of recorded event types: NOT verified here (documentation host not reachable). The DTO states retention as UNVERIFIED and never claims a window Jira did not provide.
- Person data in records: author account id, author key, remote address, object and associated item names (can be user or group names), changed values (can be e-mails). Minimisation: only record id, time, category, event source, a bounded summary (identifier-shaped or e-mail text replaced by REDACTED), object type and the author PSEUDONYM are stored; the pseudonym is the existing per-installation HMAC derivation.

## Upgrade classification
MAJOR version (scope addition). Consent: every site administrator must approve; sites that do not approve stay on the previous major without the new datasets. Consider one consent event for all 19 scopes versus packages (PERMISSION_PROPOSALS.md: workflow, licence, configuration, audit); the variant bundles them to measure the maximum impact, the owner may split it. Marketplace listing, privacy policy, security statement and the scope-justification generator must be updated before any submission; the claims gate must re-run.

## Customer consent explanation (draft, plain language)
"FirstTry would like to read more of your Jira configuration so it can show you a complete picture: your workflows and workflow schemes, screens and screen schemes, issue type schemes, custom field contexts, notification schemes, how many seats each product uses, how many people are in each group, and who changed settings (the Jira audit log). It only reads. It cannot change anything in Jira. It does not store names, e-mail addresses or account IDs from these reads: people who made changes appear only as a coded label that FirstTry cannot turn back into a name, and group members are only counted. Nothing leaves Atlassian's infrastructure. Reading the audit log needs a Jira administrator. If you do not approve, FirstTry keeps working as today and shows these areas as 'not permitted', never as empty or clean. You can switch each reading off, and delete all stored data, at any time."

## Rollback
A new major version without the scopes (or the previous major kept for sites that did not consent). Whether a granted scope can be withdrawn from an already upgraded installation without uninstalling is UNVERIFIED. Data already collected stays until its TTL (raw 90 days, audit-period up to 365 days) or delete-all; the flags can be switched off immediately without a new version. No schema migration is involved; the new storage family is write-only while the flags are on.

## Verification status of the implementation (local only)
Contract tests use response shapes recorded from the OpenAPI response schemas (no network): `tests/infra/enterprise/extendedDatasets.r77.test.ts`, `tests/infra/enterprise/auditRecordSource.r77.test.ts`. They cover flag OFF, scope missing, 401/403, malformed or oversized pages, 429 with capped Retry-After, partial read, endless paging, person-data leakage, replay and dedupe, and installation isolation. Hosted behaviour, granular-scope acceptance by Forge and the administrator-only constraint are NOT proven.

## Runtime wiring (this variant and dev/r77-scopes; all default OFF)
- Keys (ADMIN): `ft_getExtendedCoverage_v1` (stored results, no Jira call), `ft_collectExtendedDatasets_v1` (flag `ENTERPRISE_EXTENDED_DATASETS`), `ft_getChangeAttribution_v1` (flag `ENTERPRISE_AUDIT_RECORD_SOURCE`). Flags are app environment variables; absent or any value other than the exact string `true` is OFF.
- Reads run as the invoking administrator through `extendedForgePort.ts` (GET only, path allowlist, loaded lazily, unreachable from scheduled or queue entries). Results are stored under the new families `EXTENDED_DATASET` and `AUDIT_RECORD` (registered in the key, erasure, export, cost, retention, run-key and privacy inventories, DE-23 and DE-24).
- Author attribution uses the app's own actor derivation: without the customer's identity-persistence consent every author is stored as "not identified".
- Gadget: one fieldset in the review toolbar (coverage, read now, who changed configuration, read audit records now), rendered from the generic display model; a switched-off or not-permitted dataset is shown as such, never as empty.
- The manifest on dev/r77-scopes is unchanged; without the scopes (the production state) every enabled read ends NOT_PERMITTED.

## Verification of previously open facts (re-checked 2026-12-09)
| Fact | Status | Source |
|---|---|---|
| Scope sets (classic and Beta granular) of every endpoint used | VERIFIED | Official OpenAPI v3 `x-atlassian-oauth2-scopes`, spec 1001.0.0-SNAPSHOT-63fefbc9, https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json, 2026-12-09 |
| Adding scopes is a MAJOR version needing admin consent | VERIFIED | https://developer.atlassian.com/platform/forge/versions/, 2026-12-09 |
| Audit endpoint: Administer Jira permission, `offset`/`limit` (default 1000), `filter`/`from`/`to`, no projectIds/userIds | VERIFIED | OpenAPI v3 operation `getAuditRecords`, 2026-12-09 |
| Audit endpoint maximum `limit` / maximum page | UNVERIFIED | the specification states a default only; the REST reference page renders client-side and could not be read |
| Rate limits: points-based hourly quota (65,000 points global pool), per-second limits (100 GET/s default), 429 with Retry-After and RateLimit-Reason | VERIFIED (general); audit-specific cost UNVERIFIED | https://developer.atlassian.com/cloud/jira/platform/rate-limiting/, 2026-12-09 (the page does not mention audit records) |
| Forge accepts granular Jira scopes without the classic scope | UNVERIFIED | https://developer.atlassian.com/platform/forge/manifest-reference/scopes-forge/ lists only Forge-specific scopes and links to the Jira scope page; no rule on granular versus classic is stated |
| Granular scopes are Beta | VERIFIED | `state: Beta` in the OpenAPI scope metadata |
| `asApp` can call the audit endpoint | UNVERIFIED (assumed NOT) | the operation requires the Administer Jira permission of the caller; the app identity holds none; staging proof needed |
| Jira audit-log retention (180 days) and the list of recorded event types | UNVERIFIED | support.atlassian.com and confluence.atlassian.com do not resolve from this session (network allowlist); not stated in the OpenAPI |
| A granted scope can be withdrawn from an upgraded installation | UNVERIFIED | no documentation found |

## Note on the 5 failing JWT-redaction tests (root cause)
`tests/security/sanitize_text.test.ts` runs `../../tools/security/sanitize_text.mjs` from the repository root. The isolated worktree is a sparse checkout of `atlassian/forge-app` only, so `tools/` was absent, the shell pipeline wrote an empty output and every assertion saw an empty string. Not a product defect and not caused by the variant; with `tools/` checked out the 6 tests pass. The same cause explains the failures of the docs consistency tests (root `docs/` absent).
