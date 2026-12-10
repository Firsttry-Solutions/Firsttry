# Write-enabled capabilities: design, risk and safety model (R77)

Status: DESIGN ONLY. Nothing here is requested, deployed, enabled or approved. `manifest.yml` is unchanged (scopes `read:jira-user`, `read:jira-work`, `storage:app`); no write scope exists in any branch; no write port exists in the code. The capabilities below stay inside the product scope (XP13, XP14, XP15 restore, remediation execution, governed bulk administration) and remain **read-only until the owner approves each capability individually** after the assessment in section 5. Supersedes nothing: it extends `FUTURE_WRITE_ARCHITECTURE.md` (create-task path).

Scope sets are DOCUMENTED: `x-atlassian-oauth2-scopes` of the official Jira Cloud OpenAPI v3 (spec 1001.0.0-SNAPSHOT-63fefbc9; https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json). Granular scopes are marked Beta there. Whether a Forge manifest accepts the granular write scopes without the classic `manage:*` scope, and whether the call works as the invoking user with them, is UNVERIFIED until a staging run. Adding any scope is a MAJOR Forge version needing per-site administrator consent (https://developer.atlassian.com/platform/forge/versions/, read 2026-12-09).

## 1. Capabilities, scopes, risk
Classic scope shown only to REJECT it: every classic write scope here (`manage:jira-configuration`, `manage:jira-project`, `write:jira-work`) is broader than the single operation. The granular set lists everything the operation requires together.

| Capability | Operation (documented) | Granular scopes required (all together) | Classic (rejected) | Risk | Reversible by FirstTry |
|---|---|---|---|---|---|
| C1 Corrective task / marker / link (XP13, remediation) | `POST /issue`, `POST /issue/{key}/remotelink`, `PUT /issue/{key}` (label) | `write:issue:jira`, `write:comment:jira`, `write:comment.property:jira`, `write:attachment:jira`, `read:issue:jira` (create); `write:issue:jira`, `write:issue.remote-link:jira`, `read:issue.remote-link:jira` (link) | `write:jira-work` | LOW-MEDIUM: creates visible work in a project | Compensate only (human closes it); never deletes |
| C2 Restore a trashed custom field (XP15) | `POST /field/{id}/restore` | `write:field:jira` | `manage:jira-configuration` | MEDIUM: only restores what Jira still holds in trash | Re-trash needs `delete:field:jira` (separate scope, not planned) |
| C3 Trash / delete a field (clean-up, governed bulk) | `POST /field/{id}/trash`, `DELETE /field/{id}` | `delete:field:jira` | `manage:jira-configuration` | HIGH: data of the field becomes inaccessible; delete is permanent | Trash is recoverable via C2 within Jira's retention (not verified); delete is NOT |
| C4 Group administration (membership clean-up) | `POST /group/user`, `DELETE /group/user`, `POST/DELETE /group` | `write:group:jira`, `read:group:jira`, `read:user:jira`, `read:avatar:jira`; `delete:group:jira` | `manage:jira-configuration` | HIGH: removes access; wrong removal locks people out | Re-add of members only if the prior member list was stored: FirstTry stores no member identifiers, so NOT reversible by design |
| C5 Permission scheme edits (access remediation) | `POST/DELETE /permissionscheme/{id}/permission`, `PUT /permissionscheme/{id}` | `write:permission:jira` / `delete:permission:jira` / `write:permission-scheme:jira` + 6-10 read scopes | `manage:jira-configuration` | CRITICAL: changes who can administer or browse | A grant removed can be re-added only from a stored pre-image; an inventory is NOT a pre-image |
| C6 Project role actors | `PUT /project/{key}/role/{id}` | `write:project-role:jira` + 6 read scopes | `manage:jira-project` | HIGH | Same pre-image limit |
| C7 Workflow / workflow scheme / screen changes (migration, standardisation) | `POST /workflows/create`, `PUT /workflowscheme/{id}`, `POST /screens` | `write:workflow:jira`; `write:workflow-scheme:jira` + 8 read; `write:screen:jira` + 4 read | `manage:jira-configuration` / `manage:jira-project` | CRITICAL: workflow changes affect every issue; draft/publish semantics | Not reversible by FirstTry |
| C8 Filter / dashboard owner and share fixes | `PUT /filter/{id}/owner`, `PUT /dashboard/{id}` | `write:filter:jira` + read; `write:dashboard:jira` + read | `write:jira-work` | MEDIUM | Pre-image of owner/share only |
| C9 Backup / restore of configuration (XP15) | Composition of C2, C5-C8 from a stored snapshot | union of the above for the chosen object kinds | | CRITICAL | A restore is a re-creation, not a rollback; see section 3 rule 9 |

Product mapping: governed bulk admin (XP14) = C3/C4/C8 under the batch rules; safe change execution (XP13) = any of C2-C8 behind a plan; backup/restore (XP15) = C9; remediation execution = C5/C6 for access findings and C1 for task creation. Recommended release order if the owner ever approves any: C1 (already designed), then C2, then C8; C3-C7 only after a hosted pre-image proof.

## 2. Authority: who the actor is
- Writes run as the invoking, approving person (`api.asUser()`), never `asApp()`. Jira applies that person's own permissions (Administer Jira or project admin as each operation requires, DOCUMENTED per operation), so the app cannot write anywhere the person cannot. A person without the permission gets Jira's 403, which FirstTry records as REFUSED, never retried as the app.
- Scheduled and queue entries never write. A write is reachable only from an administrator-context resolver after the central authorisation decision (the pattern of `collectionForgeAdmin.ts`, pinned by a static test).
- The approver must differ from the requester (existing separation-of-duties rules; erased or unknown identities never satisfy it).

## 3. Governed safety model (mandatory for every capability, all enforced in code before any write port exists)
1. Default OFF per capability and per installation (flag plus administrator switch); a kill switch (the existing collection flag record pattern) is checked before every call of a batch, and a flipped switch stops the batch between objects.
2. Dry run first: a plan (`src/domain/enterprise/inventory/governedChangePlan.ts`, implemented here, pure) states every object, what the inventory does NOT hold and that no rollback is provided. No plan, no execution.
3. Approval by an independent person bound to `planHash`; any change of the plan, the diff or the evidence invalidates it; approvals expire.
4. Explicit per-action confirmation at execution time (the person sees the exact request and confirms each action class); no standing consent, no scheduled or implicit execution, no "apply all".
5. Idempotency: a deterministic key per (diff hash, object, intent) is stored BEFORE the call; after a timeout the app re-reads Jira to learn the outcome before any retry.
6. Blast-radius caps: at most 25 objects per plan (implemented), a per-installation daily cap, and never a cross-project or site-wide wildcard.
7. Pre-image capture: before any change of an existing object, the object's current state is read and stored (minimised, pseudonymised) as the rollback basis. A change whose pre-image cannot be read is refused.
8. Audit: an AuditEvent at request, approval, execution start, each outcome and stop; chain-anchored; unattributable execution refused.
9. Rollback honesty: restore means re-creation from what was recorded; FirstTry states that it is not a backup and never claims a faithful restore. Reversal exists only where a pre-image was captured and Jira offers the inverse operation.
10. Evidence: resolution of a finding still needs fresh read evidence after the change; a successful write is never proof.
11. Rate limits through the existing quota governor; a 429 pauses, never loops.
12. Egress none. No new outbound network; writes go to Jira through the platform API only.

## 4. Reuse of existing governance records
Campaigns carry the scope; a review item is the object; DECISION (REMEDIATION_PLANNED) holds the intent; APPROVAL holds the independent sign-off (bound to the plan hash); EXCEPTION covers risk accepted instead of changed; REMEDIATION_LINK ledger holds the idempotency key and outcome (extended with the pre-image reference); AUDIT_EVENT and the pack export carry the trail; the inventory diff (`diffInventory`) is the plan's input; coverage statements stay on every plan. No new store is needed except pre-image storage (a new family, designed when approved).

## 5. Assessment required before the owner approves any capability
Per capability: the exact operation and scope set (above), staging proof that the granular write scopes work without the classic scope and as the invoking user, a measured pre-image completeness table, a hostile test pack (wrong person, replay, partial failure, concurrent edit, kill switch mid-batch), privacy/threat-model update, Marketplace security review, listing and consent text, and a usability check that the flow adds no mandatory step for read-only customers. Customer consent explanation (draft, plain language): "Allow FirstTry to <specific action> in Jira when an administrator approves it. FirstTry will show exactly what will change, ask a second person to approve, and ask the approver to confirm. It cannot act on its own and you can switch it off at any time. It does not keep a backup of your settings."

## 6. Implemented in this branch (pure, local, no write port)
- `governedChangePlan.ts`: plan from a stored inventory diff; refuses on missing diff, not-comparable sections, duplicates, unsupported intent, over the cap; hash-bound; `execution: 'NONE'`, `writePort: 'ABSENT'`; a static test proves the module imports nothing that can write. Tests: `tests/domain/enterprise/inventory/governedChangePlan.r77.test.ts`.
- The existing single-target dry run (`changePlan.ts`, XP13) is unchanged.

## 7. Not implemented (by design, pending owner approval)
Any write port, resolver, scope, UI control, pre-image store, approval binding to `planHash`, execution engine or kill-switch wiring for writes.

## 8. Later slices on branch dev/r77-write-caps
C1: WRITE_CAPABILITY_CREATE_TASK_R77.md; C2: WRITE_CAPABILITY_RESTORE_FIELD_R77.md; C3 (trash half only, permanent delete not implemented): WRITE_CAPABILITY_TRASH_FIELD_R77.md. All default OFF, BRANCH_PROVEN only, none customer-reachable. C4-C9 not started (C4 needs a member pre-image store that holds person identifiers: a privacy and owner decision first).
C5-C9 (branch dev/r77-write-caps-c5): one shared engine `governedWriteEngine.ts` (the C2/C3 flow written once) plus a spec per capability, DOMAIN/PLANNING LAYER ONLY, all BLOCKED_BY_PERMISSION_DECISION (scopes not in `manifest.yml`; no variant manifest, adapter, resolver or UI): C5 WRITE_CAPABILITY_PERMISSION_SCHEME_R77.md (add/remove one non-person grant; person holders and administrator-class adds refused), C6 WRITE_CAPABILITY_PROJECT_ROLE_ACTORS_R77.md (one group actor; person actors refused), C7 WRITE_CAPABILITY_WORKFLOW_SCREEN_R77.md (screen create, mapping on an unused workflow scheme; no automated rollback), C8 WRITE_CAPABILITY_FILTER_DASHBOARD_R77.md (remove one share; owner change refused, person data), C9 WRITE_CAPABILITY_CONFIG_RESTORE_R77.md (composition of C2/C5/C6 re-creation; no snapshot store). C4 remains HELD (owner privacy decision on member pre-image storage). Person-identifier pre-images are not stored anywhere in C5-C9.

## 9. Consolidated scope assessment (branch dev/r77-write-scope-assessment)
`WRITE_SCOPE_ASSESSMENT_R77.md` (+ `write_scope_assessment_r77.json`) verifies the operations and Beta granular scope names of C1-C9 against the Jira OpenAPI document, lists what each scope also authorises, assesses consent and hosted acceptance, and recommends an order that differs from section 1 (C8 dropped: its documented operations are owner-only). Isolated variant manifests exist for C5-C9 (none for the held C4) and an operation allowlist contract (`src/domain/enterprise/writes/jiraWriteAllowlist.ts`). Nothing is activated; the shipped manifests are unchanged.
