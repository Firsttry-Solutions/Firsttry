# Write capability C1: create one corrective task (R77)

Status: NOT COMPLETE. DOMAIN WORKFLOW, FAKE-PORT TESTS, VARIANT ADAPTER AND VARIANT MANIFEST ONLY. NOT ACTIVATED, NOT REQUESTED, NOT REACHABLE FROM THE SHIPPED APP. No resolver, storage family, gadget screen, licence row or audit row exists yet (section 7); customer-facing acceptance and hosted acceptance do not exist, so the capability must not be described as available. Extends `WRITE_CAPABILITIES_DESIGN_R77.md` (C1, first in its order) and `FUTURE_WRITE_ARCHITECTURE.md`; same governed model as `WRITE_CAPABILITY_RESTORE_FIELD_R77.md`.

## 1. Scope and why it is first
One finding, one task, no bulk (blast radius: 1 issue per change, 10 per installation per day). Creation is additive and cannot remove access or data; reversal is compensation by a person. Competitor pain point addressed: remediation that stays a spreadsheet (competitor register CR-07 "finish executable workflows ... remediation verification"). Not a claim of parity or superiority.

## 2. Operation and scope verification (fetched 2026-12-09; OpenAPI v3 version 1001.0.0-SNAPSHOT-e82c897d1065a0bb38977931bb0b8397a55cf28f, https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json)
| Operation | Classic (rejected: broader) | Granular (Beta), verbatim | Status |
|---|---|---|---|
| `POST /rest/api/3/issue` (create; 201, 400, 401, 403, 422) | `write:jira-work` | `write:issue:jira`, `write:comment:jira`, `write:comment.property:jira`, `write:attachment:jira`, `read:issue:jira` | VERIFIED |
| `GET /rest/api/3/issue/createmeta/{projectIdOrKey}/issuetypes` | `read:jira-work` | `read:issue-meta:jira`, `read:avatar:jira`, `read:field-configuration:jira` | VERIFIED |
| `GET /rest/api/3/search/jql` | `read:jira-work` | `read:issue-details:jira`, `read:audit-log:jira`, `read:avatar:jira`, `read:field-configuration:jira`, `read:issue-meta:jira` (listed as such; `read:audit-log:jira` is NOT requested here because the adapter uses only fields the other scopes cover: UNVERIFIED that it works without it) | VERIFIED list, behaviour UNVERIFIED |
| `GET /rest/api/3/issue/{key}` | `read:jira-work` | `read:issue-meta:jira`, `read:issue-security-level:jira`, `read:issue.vote:jira`, `read:issue.changelog:jira`, `read:avatar:jira`, `read:issue:jira`, `read:status:jira`, `read:user:jira`, `read:field-configuration:jira` | VERIFIED |
The variant requests the union in `variants/write-create-task/manifest.write-create-task.variant.yml` (mainline plus 18 scopes, pinned to `TASK_SCOPES` by a test): the documented sets include scopes only because the response schemas embed users, votes, groups, options; the app stores none of that. Offline manifest validation (Forge manifest validator, scratch copy): `success=true errors=0 warnings=0`. `forge lint` with the public app id NOT run. UNVERIFIED: Forge acceptance of Beta granular scopes without classic ones; `asUser` with only these scopes. Adding scopes is a MAJOR Forge version needing administrator consent (https://developer.atlassian.com/platform/forge/versions/). Scope impact: this is a materially larger consent than C2 (issue creation, 18 scopes); the owner may prefer a narrower design (for example create-only with a separate verification path) before any request.

## 3. Workflow (`src/domain/enterprise/writes/createTask.ts`)
propose (administrator A: exact request preview bound to `planHash`; the target must allow the issue type; the marker label must not exist) -> approve (a DIFFERENT administrator; bound to the hash; 24 h plan, 4 h approval) -> execute (the approver only; DRY RUN default; real run needs `{planHash, actions:['CREATE_TASK'], itemCount:1}`) -> read-back verification (issue exists, same project, same summary, carries the marker) -> mandatory audit at every step. Kill switch flag `ENTERPRISE_WRITE_CREATE_TASK` (default OFF) plus the injected installation switch before the call. Licence table `TASK_LAPSE_CLASS`: propose and execute NEW_PAID_WORK, approve and reconcile CONTINUE_AUTHORISED_WORK, cancel FREE_FLOOR, view EVIDENCE_ACCESS. Request text is bounded (summary 200, description 2000, 3 labels) and identifier-shaped text is replaced; labels with the reserved `ft-` prefix are refused.

Duplicate prevention and unknown outcomes (the key difference from C2): Jira search lags behind writes (documented by Atlassian), so "the marker is not found" does not prove "nothing was created". The workflow therefore NEVER retries after an ambiguous result (timeout, 5xx, unreadable 201): the state becomes UNKNOWN_OUTCOME and `execute` refuses. Only the approving administrator can reconcile: the single issue found by marker (and verified by a read) is adopted; more than one fails closed (DUPLICATE_MARKERS); "none exists" can be declared only after a 10-minute wait and reopens the approval for exactly one new attempt. A crashed executor's lease expiry also requires reconciliation, never a re-send.

## 4. What Atlassian logs and what happens in Jira (disclosure shown in every plan)
The issue is created as the approving administrator (reporter); creation appears in the issue history. Project automation rules, notifications, webhooks and other apps react to a new issue exactly as for any new issue and are NOT controlled by FirstTry (UNKNOWN per site). Whether the Jira admin audit log lists issue creation is UNVERIFIED. A created task is not evidence of resolution.

## 5. Rollback (compensation only, exact)
The plan records the created issue key. Reversal: a person closes or deletes the issue in Jira; FirstTry never deletes, edits or transitions an issue (deleting needs `delete:issue:jira`, not requested). Partial failure is a recorded state (UNKNOWN_OUTCOME or FAILED) with the key if known.

## 6. Local evidence (fake port, no Jira call)
`tests/domain/enterprise/writes/createTask.r77.test.ts` (10) and `tests/infra/enterprise/writeCreateTaskVariant.r77.test.ts` (6): happy path with dry-run default and replay; flag OFF, kill switch, non-admin, unattributed; input validation and redaction; self-approval, executor not approver, replayed approval, tampered request, wrong or missing confirmation, expiry; stale target and pre-existing marker; 403, unverifiable issue, 429 pause and single resume; ambiguous outcome with lagging search (no second create, reconcile adopts after verification, wait rule, duplicate markers); kill switch before the call, daily cap, concurrent executes, mandatory audit failure, installation isolation, licence matrix; static imports and port surface; adapter allowlist (one POST path, three GET shapes), exact request body keys, status mapping, `asUser` only, manifest pinning.

## 7. Not done (blocks completion)
Resolver keys and module, registry/lapse/audit/classification rows, storage family and store adapter (the C2 store is typed for restore records), installation switch record, gadget screens, privacy-assessment element, hosted proof, usability measurement, Marketplace review. Hosted-proof plan: staging site with the variant major: verify the scope set works as `asUser`, create-permission errors (403/400), read-after-write lag of search and the marker lookup, behaviour of project automation and notifications, duplicate behaviour after a forced timeout, 429 headers.

## 8. Risk register
| Risk | Severity | Mitigation | Residual |
|---|---|---|---|
| Duplicate tasks after a lost response | MEDIUM | marker label, no auto retry, reconcile with wait | an operator who declares "none exists" too early can create a second task |
| Automation or notifications triggered by the new issue | MEDIUM | disclosed; dry run shows the exact request | effects per site UNKNOWN |
| Large consent (18 scopes) | HIGH (commercial/security review) | separate variant, major version, owner decision | adoption impact unmeasured |
| Issue text contains personal data | LOW | bounded, identifier-shaped text replaced; approver reads the request | free names in text are not detected |
| Task mistaken for proof of remediation | MEDIUM | disclosure text, verification stays read-evidence based | user interpretation |

## 9. Owner approvals required to activate (none requested)
Capability decision; the MAJOR version with the 18-scope consent and its Marketplace listing, privacy, DPA and security-questionnaire changes; the resolver, store family and screens slice; the staging package and hosted proof; default-ON policy (flag stays OFF); production deploy and external commitments separately.
