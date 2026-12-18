# Write capability C2: restore a trashed custom field (R77)

Status: NOT COMPLETE. IMPLEMENTED LOCALLY BEHIND A FAKE PORT, NOT ACTIVATED, NOT REQUESTED. A capability is not classified complete before customer-facing acceptance and hosted acceptance exist; neither exists (section 10). Branch `dev/r77-write-caps` (base `dev/r77-scopes` cbe6794d). `manifest.yml` is unchanged (three scopes). Since the second pass the five resolver keys exist in the registry (module `write-restore-field`, lapse rows, audit rows, classification) but the Forge shell never supplies the port or the change store, so every key answers ENTERPRISE_ADAPTER_NOT_WIRED; there is no storage key, gadget control or Forge function (a static test pins which files may reference the workflow). Extends `WRITE_CAPABILITIES_DESIGN_R77.md` (section 1 row C2, section 3 safety model).

## Why this capability first
The design doc's order is C1, then C2, then C8. C1 (corrective task) is already specified in `FUTURE_WRITE_ARCHITECTURE.md` and needs five granular scopes plus issue-visible side effects; C2 was chosen as the first fully governed write because:
- One scope: `write:field:jira` (documented for `POST /rest/api/3/field/{id}/restore`, 200 per OpenAPI). The classic alternative `manage:jira-configuration` is rejected as broader than the operation.
- It adds back something Jira itself removed; it deletes nothing, removes no access, and cannot widen who can see data (contrast C4/C5/C6: removing or granting access, rated HIGH/CRITICAL, and not reversible by design because FirstTry stores no member or grant pre-image).
- Pre-image and verification are fully readable with the read APIs the inventory already uses (`field/search/trashed`), so "write, then prove by fresh read" is possible end to end.
- Competitor register (`firsttry-private/r77/competitor_requirements_r77.md`): CR-08 states that backup/restore competitors (Revyz, Salto, CMJ) carry 23+ write scopes, and CR-02/duplicates-cleanup competitors use write actions. A single-scope, second-person-approved restore is the narrowest member of that family, so it measures consent friction at minimum permission cost. CR-08 says "do not build restore" for configuration backup; this capability is NOT a backup and says so in every plan. The owner directive (continue gated write development) overrides the earlier "not requested" default only for isolated development.
- Reversal: the exact inverse (re-trash) exists in Jira but needs `delete:field:jira`, which this capability deliberately does not request. The rollback plan is therefore exact but MANUAL (section 4). This is the main residual risk and is stated, not hidden.

## 1. Workflow (implemented in `src/domain/enterprise/writes/`)
1. Propose (administrator A, licence NEW_PAID_WORK): up to 10 `customfield_N` ids; every field is read live and must be TRASHED; any other state (active, absent, forbidden, rate limited) REFUSES the whole plan (never trimmed). Output: hash-bound plan (`planHash` over scope digest, proposer pseudonym, snapshot hash and items), pre-image per item (id, bounded redacted name, salted name digest, state), preview of the rollback plan, the disclosure texts, blast radius. Same plan from the same proposer is idempotent (deterministic change id).
2. Approve (administrator B different from A, licence CONTINUE_AUTHORISED_WORK): bound to `planHash`; refused for self-approval, unattributed actors, a hash mismatch, a tampered record, an expired plan (24 h), a replay.
3. Execute (the approver only, licence NEW_PAID_WORK): DRY RUN is the default and reads only. A real run needs `mode: 'EXECUTE'` plus a confirmation that repeats the plan hash, the single action class `RESTORE_FIELD` and the item count. Before the first write every pre-image is re-read; any drift refuses (state STALE). Then per item: kill switch and flag re-checked, intent + idempotency key persisted (CAS), `POST restore` as the approver, read-back must show ACTIVE (a 204 is not proof). Stop at the first failure. 429 pauses (Retry-After clamped to 1..300 s) and a later execute resumes only unsent items. An ambiguous error (5xx, timeout) is resolved by a read, never by a blind retry. Approval lives 4 h.
4. Audit (MANDATORY chain class, validated by the real `validateAuditInput`): PROPOSED, APPROVED, EXECUTION_STARTED, ITEM (each), EXECUTION_FINISHED, CANCELLED, plus best-effort DENIED and DRY_RUN. If a mandatory append fails the action does not happen (or the batch stops). A switched-off capability audits nothing.
5. Cancel (FREE_FLOOR, any licence state) and view (EVIDENCE_ACCESS).

Controls table
| Control | Where |
|---|---|
| Kill switch `ENTERPRISE_WRITE_RESTORE_FIELD` (exact string `true`, default OFF) plus an installation switch `killSwitchAllows()` | checked on propose, approve, execute and before EVERY port call |
| Max items | 10 per plan/execution, 50 per installation per UTC day (reserved atomically after the claim) |
| Actor | writes run as the approving administrator (`asUser`); scheduled and queue entries never write; Jira's own permission check is the final authority (403 recorded, never retried as the app) |
| Idempotency | key `ik_<32 hex>` of (plan hash, field, action) stored BEFORE the call; replay of a finished change calls nothing |
| Concurrency | CAS claim; a second executor gets CONCURRENT_MODIFICATION; a crashed executor's lease (120 s) expires and the run resumes without resending verified items |
| Licence | table `WRITE_RESOLVER_LAPSE_CLASS` (propose/execute NEW_PAID_WORK; approve CONTINUE_AUTHORISED_WORK; cancel FREE_FLOOR; view EVIDENCE_ACCESS); not added to `KEY_LAPSE_CLASS` because no resolver exists; the fail-closed default (NEW_PAID_WORK) agrees, test pinned |
| Privacy | pseudonymous actor refs only; field names that look like an e-mail or account id are stored as `[REDACTED]`; views show 8-character actor labels |

## 2. What Atlassian logs (disclosure shown in every plan)
Jira records the restore in its audit log under the approving administrator's account (the call is made as that user). The exact event name and retention are UNVERIFIED until a hosted run. Atlassian also keeps platform request and app invocation logs that FirstTry cannot see. FirstTry's own audit record (an app-computed SHA-256 chain in the app's storage, not independent tamper evidence) holds pseudonyms only.

## 3. Scopes, manifest variant, consent
| Scope | Purpose | Status |
|---|---|---|
| `write:field:jira` | `POST /rest/api/3/field/{id}/restore` | documented granular scope (Beta), per the design doc / OpenAPI v3 `x-atlassian-oauth2-scopes`; whether Forge accepts it without a classic scope and works with `asUser` is UNVERIFIED until staging |
| nine granular reads (`read:field:jira`, `read:field-configuration:jira`, `read:custom-field-contextual-configuration:jira`, `read:screen:jira`, `read:screen-tab:jira`, `read:project:jira`, `read:project-category:jira`, `read:avatar:jira`, `read:user:jira`) | association capture (contexts, project associations, screens) and trashed-field reads | VERIFIED as the documented granular sets (OpenAPI, 2026-12-09); the contexts endpoint lists only `manage:jira-configuration` as classic, so the granular reads are required in the variant; the trashed/active field search accepts classic `read:jira-work` (VERIFIED) |

The scopes exist ONLY in `variants/write-restore-field/manifest.write-restore-field.variant.yml` (mainline manifest plus the ten lines above; a test pins the exact list). The rollback permission variant and its verification are in `WRITE_CAPABILITY_RESTORE_FIELD_ROLLBACK_SCOPE_R77.md`. Offline validation with the Forge manifest validator (`/tmp/ft-stage/validate_manifest2.cjs` logic, run from the app directory on a temporary copy): `manifest.yml success=true errors=0 warnings=0`; variant `success=true errors=0 warnings=0`. Coordinator-side `forge lint` with the public app id is still required before any staging package (R68 gate) and was NOT run.

Impact (as for the read scopes): adding a scope is a MAJOR Forge version; every site administrator must consent before the new major applies (https://developer.atlassian.com/platform/forge/versions/, read 2026-12-09, per the read-scope impact doc). Sites that do not consent stay on the previous major without the capability. Marketplace listing, privacy policy and security questionnaire answers must change from "read only" to "can change configuration when two administrators approve".

Customer consent text (draft): "Allow FirstTry to restore custom fields from Jira's trash when an administrator approves it. FirstTry shows exactly which fields, asks a second administrator to approve, and asks the approver to confirm. It cannot act on its own and you can switch it off at any time. It does not keep a backup of your settings and cannot undo the restore by itself."

## 3a. Verified and unknown EFFECTS of a restore (code: `RESTORE_EFFECTS`; the operator must acknowledge its hash at proposal and at confirmation)
Sources fetched 2026-12-09: S1 https://confluence.atlassian.com/servicedeskcloud/edit-or-delete-a-custom-field-1097176227.html; S2 https://support.atlassian.com/jira-cloud-administration/docs/delete-or-restore-a-field; S3 OpenAPI v3 `deleteCustomField` 400 text (https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json); S4 https://support.atlassian.com/atlassian-cloud/kb/saved-filters-best-practice-for-preventing-broken-queries. The Atlassian support host was not reachable from this session directly; S1, S2, S4 text was obtained through a search/extract service and is quoted from those excerpts.
| Effect | Status | Evidence |
|---|---|---|
| Field reappears on every issue screen it is configured on; users can use and store data immediately | VERIFIED | S1 "The field reappears on any issue screens it's configured to. Your users can immediately begin interacting with the field and storing data against it." |
| Re-added to the places it was used, with all its data (values hidden while trashed become visible again) | VERIFIED | S2 "it'll be re-added to all of the places it was used, along with all of its data" |
| 60 days after trashing the field and its data are permanently deleted; restore impossible afterwards | VERIFIED | S1, S2 |
| While trashed the field "appears to your users as if it's been deleted ... may still see the field in some of your site's schemes" | VERIFIED | S1 |
| Which contexts, field configurations, screens come back; whether any changed while trashed | UNKNOWN | no detail documented; FirstTry reads contexts/projects/screens before and after |
| Restore could widen access (field-based permission grants, issue security levels, user/group-picker rules) | UNKNOWN: do not assume it cannot | S3 shows fields can be referenced by permission and issue security schemes; no document says whether such rules are suspended while trashed and reactivated on restore |
| Saved filters, dashboard gadgets, boards and subscriptions that reference the field work again / return different issues | UNKNOWN | S4 describes filters breaking on missing fields only |
| Automations, workflow functions, apps re-attached | UNKNOWN (sources disagree) | S1: "may break"; S2: removed on delete and "re-added to all of the places it was used" on restore |
Workflow consequences (implemented and tested): propose and confirm both require the effects hash (`EFFECTS_NOT_ACKNOWLEDGED` otherwise); the plan stores the pre-change associations (context, project and screen ids, UNKNOWN kept as null) inside the hashed snapshot; execution re-reads field state, name and associations for EVERY item before the first write and rejects a stale plan (state STALE); after each verified restore the associations are read again and the exposure change (added contexts/projects/screens) is stored and shown to the approver. A larger "after" set is the observable sign of re-exposure; its meaning for access is still UNKNOWN until the hosted proof.

## 4. Rollback (exact, manual)
For every verified item the record carries a `RollbackPlan` (newest first, hash sealed): `POST /rest/api/3/field/{id}/trash` (needs `delete:field:jira`, NOT requested, so the app does not run it), the manual alternative (a Jira administrator trashes the field in Settings > Issues > Custom fields) and the verification read (`GET /rest/api/3/field/search/trashed?id=...` lists it). The plan is shown before approval (preview of all items) and after any run (restored items only). Partial failure: restored items stay restored and are listed; the rest are NOT_ATTEMPTED and need a fresh plan and approval. Automating the inverse is a separate capability (C3 trash) and a second owner decision.

## 5. Acceptance criteria and local evidence
All executed in `tests/domain/enterprise/writes/restoreField.r77.test.ts` (27) and `tests/infra/enterprise/writeRestoreFieldVariant.r77.test.ts` (6) against a fake port: the happy path with dry-run default; flag OFF and kill switch (no read, no store, no audit); unauthorised, unattributed and system-job callers; self-approval, executor not approver, replayed approval, approval reuse for another plan; tampered plan hash/items/confirmation; stale snapshot (restored elsewhere, renamed, deleted); partial failure with exact rollback plan; 403; accepted-but-not-effective write; ambiguous error (applied, not applied, read also fails then reconcile); 429 mid-batch with clamped Retry-After, early resume refused, resume sends only unsent items; kill switch flipped mid-batch; concurrent executes; crashed executor lease; mandatory audit failure; licence matrix over five licence states; installation isolation including a record copied across scopes; personal-data minimisation; static proof that nothing in `src/` imports the module, the port has exactly one write method and the mainline manifest keeps three scopes; adapter allowlist (one POST path, GET shapes), `asUser` only, no body, status mapping, Retry-After parsing, manifest variant diff.

## 6. Risk register
| Risk | Severity | Mitigation | Residual |
|---|---|---|---|
| Restored field changes behaviour (appears on screens, in JQL/automation) | MEDIUM | pre-image + preview of "not a backup" statement; two administrators; max 10 | contexts, screens and automation effects of a restore are UNVERIFIED; hosted proof table needed |
| No automated rollback | MEDIUM | exact manual plan; re-trash needs a separate scope and decision | operator must act; time to revert depends on a human |
| Approver lacks Administer Jira | LOW | Jira 403 recorded as FAILED; app never retries as itself | none |
| Jira returns 204 without effect or a read lags (eventual consistency) | MEDIUM | read-back decides; failure stops; no blind retry | a lagging read can flag a successful restore as FAILED: the next dry run shows the true state; hosted measurement needed |
| Replay/duplicate (double click, retry, two tabs) | LOW | deterministic ids, CAS claim, stored keys, terminal replay returns stored result | none known |
| Drift between plan and run | LOW | collective re-read before first write; per-item API conflict | change in the milliseconds between read and write |
| Person data in field names or audit | LOW | redaction heuristic + pseudonyms; heuristic only (`containsDirectIdentifier`) | a display name (non e-mail) in a field name is stored |
| Scope consent friction / listing change | HIGH (commercial) | separate variant, major version, optional split of consent | adoption impact unmeasured; no claim of benefit |
| Beta granular scope behaviour | MEDIUM | staging proof gate | UNVERIFIED |
| Existing read-only static guards forbid POST in `src/` | by design | adapter lives in `variants/`; activation must move it with an explicit reviewed exemption | activation work item |

## 7. Hosted-proof plan (staging site only; NOT done; needs owner approval of the staging package)
1. `forge lint` coordinator-side with the public app id on the variant manifest; deploy the variant major to a throwaway development site; consent as a site administrator.
2. Verify: (a) `write:field:jira` alone suffices (no `manage:*`); (b) `asUser` works for an Administer-Jira person and returns 403 for a non-admin; (c) `GET field/search/trashed?id=` works under the granted read scope; (d) what a restore brings back (contexts, options, screen placement, issue data) compared with the trashed state; (e) the exact Jira audit-log entry, its actor and retention; (f) read-after-write lag distribution; (g) behaviour of restore on an already-active field (status code); (h) 429 headers.
3. Run the hostile scenarios against the real site with the flag ON: second-admin approval, tampered hash, drift (restore in UI between plan and run), kill switch mid-batch, 2 parallel executes, expired approval.
4. Record measured results in an acceptance table; any UNVERIFIED item left open keeps the capability OFF.

## 8. Owner approvals required to activate (none requested or implied)
1. Approve the capability (restore only) after reading sections 3, 4 and 6.
2. Approve the MAJOR Forge version carrying `write:field:jira` (and, if the read variant is not already approved, its read scopes) and the consent text; Marketplace listing, privacy policy, DPA and security-questionnaire changes.
3. Approve moving the adapter into `src/infra/enterprise/`, the resolver keys (rows added to `KEY_LAPSE_CLASS` and the registry), storage family for change records and day counters (registered in the key, erasure, export, retention, cost and privacy inventories: not done because no storage exists yet), audit kinds in the coverage policy, and a gadget control; each is a separate reviewed slice, with the repository's read-only static guards given an explicit exemption for this one adapter.
4. Approve the staging package, the hosted-proof run (section 7) and its results.
5. Approve default-ON per installation (the flag stays OFF by default; an administrator switch is recommended in addition).
6. Production deploy, billing/licensing impact and external commitments: separate owner approvals as always.

## 9. Not implemented here
Resolver, registry and lapse-table rows, storage adapter and inventories, gadget UI, Forge function entries, pump or scheduled behaviour (none by design), automated rollback, per-installation administrator switch UI, and every other capability C4-C9 (C1: WRITE_CAPABILITY_CREATE_TASK_R77.md; C3, the trash inverse, domain level only: WRITE_CAPABILITY_TRASH_FIELD_R77.md). The change loader of this workflow also refuses a record of another capability (CHANGE_NOT_FOUND), added with C3 because both share the WRITE_CHANGE family.

## 10. Integration status and what blocks completion (second pass)
| Item | State |
|---|---|
| Resolver keys `ft_writeRestoreField{Propose,Approve,Execute,Cancel,Get}_v1` (ADMIN_LICENSED / ADMIN), central separation hook on approve, strict request fields, persistable attribution required | DONE, tested (`resolverModule.r77.test.ts`) |
| Licence: rows in `KEY_LAPSE_CLASS` equal to `WRITE_RESOLVER_LAPSE_CLASS` (test pinned); workflow re-checks the class | DONE |
| Audit: the four state-changing keys are in `MANDATORY_AUDIT_KEYS` (execute only in EXECUTE mode), coverage policy and its document regenerated; the workflow appends its own per-step MANDATORY events through `deps.audit` | DONE |
| Effects acknowledgement, association capture, execution-time revalidation, exposure report | DONE (section 3a) |
| Production Jira port | NOT WIRED: lives in `variants/` (needs the write scope; the repo's read-only static guards forbid POST in `src/`); `deps.writeRestore` is never set by the Forge shell (static test) |
| Change store in Forge storage | BUILT (`src/infra/enterprise/writeChangeStore.ts`): new family WRITE_CHANGE (`ft:gov:v1:wchg:`, audit-period 365-day TTL on every key). Compare-and-set = append-only create-only version slots (`failIfExists`; one concurrent writer wins), per-day counter and the kill switch use the same chain. Registered in the key families, retention class GOVERNANCE_RECORDS, erasure (NOT reached, stated: only TTL and delete-all remove the pseudonyms), export (never exported), cost (not measured), run-key scope (installation: reached by delete-all enumeration), privacy assessment DE-25, deletion/enumeration fixtures. Hosted behaviour of `failIfExists`, listing order and TTL on these keys is UNVERIFIED (same mechanism as the campaign head chain) |
| Installation kill switch | BUILT: append-only record in the same family; ABSENT = OFF (an administrator must switch it on); keys `Enable` (NEW_PAID_WORK) and `Disable` (FREE_FLOOR, works in every licence state); read before every Jira call of a batch; a malformed or unreadable record is OFF. The record expires with its TTL (365 days) and then reads OFF |
| Gadget screens | BUILT (`governance/writeRestore.ts`, closed section, requests nothing until opened): effects list (documented vs UNKNOWN) shown before any control, acknowledgement checkbox, propose, change id, approve (different administrator), dry run, typed confirmation `RESTORE <n> FIELDS`, cancel, switch on/off, per-item status ("restored and confirmed by reading it back" only for RESTORED_VERIFIED), exposure change and the manual reversal. jsdom-tested; NOT usability-tested, NOT accessibility-audited with assistive technology, NOT seen by any customer |
| Automated rollback execution | NOT BUILT (permission variant and adapter only; `WRITE_CAPABILITY_RESTORE_FIELD_ROLLBACK_SCOPE_R77.md`) |
| Hosted acceptance (section 7), usability measurement, Marketplace review | NOT DONE |
Hosted acceptance (section 7), customer-facing acceptance and a usability measurement do not exist. Therefore C2 is NOT complete and must not be described as available, shipped or compliant in any matrix, listing or customer text.
