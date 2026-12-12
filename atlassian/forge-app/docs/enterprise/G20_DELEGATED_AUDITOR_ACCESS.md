# G20: delegated, read-only auditor access (R76 final closure)

Status labels: IMPLEMENTED, LOCALLY_REACHABLE (real registry, guard, handlers; simulated platform context). NOT CI_PROVEN at a pushed SHA, NOT HOSTED, NOT PRODUCTION, NOT CUSTOMER. Feature switch default OFF.

## 1. Platform feasibility (what was investigated)
- The app cannot mint Atlassian credentials, products or Jira permissions for a person. The only identity a resolver sees is the server-supplied `context.accountId` (plus `cloudId`/installContext); the client payload is never an identity. Therefore G20 is an in-app **grant record**, not an Atlassian permission.
- Module access (Forge docs, fetched 2026-12-08; the pages are terse and UNVERIFIED on hosted behaviour):
  - `jira:adminPage` (developer.atlassian.com/platform/forge/manifest-reference/modules/jira-admin-page/): "adds an item in the Apps section of the left navigation of Jira admin settings". The page documents no access property other than `displayConditions` (examples use `isAdmin: true`). Jira admin settings are reachable only by administrators, so a delegated auditor will NOT normally reach this page.
  - `jira:dashboardGadget` (.../jira-dashboard-gadget/): visibility control is `displayConditions` only ("users without the permission to use it will see an error message"). The shipped manifest declares no display condition, so any Jira user who can view a dashboard carrying the gadget can load its UI; the resolvers (not the UI) decide. This is the existing surface the auditor uses. Whether a given non-admin can add/see the gadget on a given dashboard is a Jira dashboard-sharing matter an administrator controls: HOSTED PROOF NEEDED.
  - `jira:globalPage` (.../jira-global-page/): has `displayConditions` and `unlicensedAccess`; the page does not state default audience. Not used here.
- Result: **no manifest change, no new scope, no new module, no new function key** is required for the implementation. All new resolver keys are registered through the existing enterprise registry on the existing `get-status-snapshot-fn` resolver (`registerEnterpriseModules`), exactly like the other enterprise keys. Scopes stay read:jira-user, read:jira-work, storage:app.
- Customer-controlled identity: a grant is stored under the installation-keyed `ap1_` pseudonym of the account id. It therefore requires identity persistence (`ENTERPRISE_IDENTITY_PERSISTENCE=ON`). With it OFF, granting is refused (`IDENTITY_PERSISTENCE_NOT_APPROVED`) and an auditor matches no grant (generic refusal). Licence activation is not consent.

## 2. OWNER ESCALATIONS / decisions
1. **Enable switch.** `ENTERPRISE_AUDITOR_ACCESS=ON` (Forge environment variable, exact value) enables grants and auditor reads. Default OFF. Setting it is a deployment/config action: owner approval required. Identity persistence must also be ON.
2. **Where the auditor opens the app.** The auditor needs a place to load the gadget UI: a dashboard with the gadget, shared by an administrator. If the owner wants a dedicated page for non-admins, a new module would be needed (NOT applied, documented diff only; a manifest change needs owner approval and a version bump):
   ```yaml
   jira:globalPage:
     - key: firsttry-evidence-auditor-page
       title: "FirstTry Evidence (auditor)"
       resource: govGadget2141
       resolver:
         function: get-status-snapshot-fn
   ```
   Same resource and resolver (no second code path). Caveat: the existing UI bundle drives its first load from admin-oriented resolvers; the auditor workspace is mounted from `mountGovernanceSections`, whose host may not be reached by a non-admin in the current main.ts flow. HOSTED UNVERIFIED. Escalated, not assumed.
3. **Grant management is free-floor** (class ADMIN, capabilities EXPORT_EVIDENCE for grant/revoke, VIEW_EVIDENCE for list): exposing already-stored evidence is not premium activation; revoke is allowed in every licence state and with the switch OFF. Owner to confirm this classification.
4. **Export disclosure (R76G, replaces the earlier full-scope-only rule).** A delegate NEVER receives the evidence pack v5 (it is monolithic and installation-wide). An export grant (PACKS + `exportAllowed`, any class subset, optional campaign restriction) delivers a SCOPED EXTRACT (`firsttry-scoped-extract/1`, plan `packFormat: SCOPED_EXTRACT_1`): effective scope = intersection of requester permission (the grant), evidence classes, project and campaign scope; the filter runs BEFORE any count, digest or manifest (`src/domain/enterprise/exportScope.ts`, `reporting/scopedExtract.ts`); the coverage manifest declares every section PRESENT / ABSENT / UNKNOWN with a STATIC reason and the scope digest. No actor appears in the extract. Snapshot evidence (installation-wide) is delivered only when SNAPSHOTS is in scope and no project/campaign restriction applies; the remediation-history section is UNKNOWN (`VIEWER_AUTHORISED_JIRA_ACCESS_UNAVAILABLE`): no app-level Jira read is used to bypass user-level access. Records whose project/campaign attribution cannot be verified are excluded (fail closed) without being counted; audit events carry no verifiable attribution and are therefore excluded under a restricted scope. Only the latest exportable run is addressable; any other run id gets the same generic answer. Each page: fresh build from live storage, plan hash must equal the request (the plan covers scope and content, so a scope reduction, a different grant or a concurrent in-scope change ends the session with `EXPORT_SESSION_ENDED`), and a FRESH grant read AFTER the bytes are built must still show the same grant id and revision (revoked / expired / reduced => refused). No archive or session record is stored server-side. Limits: no PACKINTEG signature yet (the manifest digest is the signing input); campaign attribution relies on `payload.campaignId`; the extract is not offline-verifiable with `verify.mjs`.
5. Hosted proof of all of the above, and an update of the LICWIRE (95), REACH (94) and registry inventories: G20 adds 12 enterprise keys (11 + `ft_auditorScopeReduce_v1`).

## 3. Design
Pure domain `src/domain/enterprise/auditorGrants.ts`; store `src/infra/enterprise/auditorGrantStore.ts` (control record `auditors` of the `ftjob` entity, compare-and-set ledger, deleted by delete-all like `roles`); guard `src/resolvers/enterprise/auditorGuard.ts`; module `modules/auditorAccess.ts`; registry extension `audience: 'GRANTED_AUDITOR'` + fixed server-side `auditorNeed` per key; UI `src/gadget-ui/src/governance/auditorAccess.ts`.

Grant: Atlassian account id, evidence classes (SNAPSHOTS, PACKS, AUDIT_HISTORY, REMEDIATION_HISTORY; read-only), optional campaign ids (only with AUDIT_HISTORY alone: the decisions list is the only DTO with a campaign dimension), `exportAllowed` (default false; needs all classes), REQUIRED explicit expiry (future, at most 90 days). Grants are immutable (no widen, no extend; change = revoke then new grant); history is kept.

Every auditor call (`ft_auditor*`): feature switch -> store -> verified account id and installation from the server context only (same derivation as the admin path; payload/top-level fields ignored) -> persistable identity -> FRESH ledger read -> `evaluateAuditorAccess` (installation, actor, revoked, expired, class, export, campaign) -> audit event (use or denial) -> handler. No Jira administrator probe, no licence read, no cache. The handlers reuse the existing reporting handlers and DTOs (risk list, audit, decisions, remediation lists, paged export) over a deps object whose authorisation is the grant (never VIEW_EVIDENCE, never a paid capability). Nothing starts collection, analysis, a campaign or remediation-history generation. A person without a grant, without identity, or in another installation gets one generic refusal.

Keys: administrator (verified Jira admin, existing guard): `ft_auditorGrant_v1`, `ft_auditorRevoke_v1`, `ft_auditorGrantList_v1`. Auditor: `ft_auditorMyAccess_v1`, `ft_auditorSnapshots_v1`, `ft_auditorPacks_v1`, `ft_auditorAudit_v1`, `ft_auditorDecisions_v1`, `ft_auditorRemediation_v1`, `ft_auditorExportOpen_v1`, `ft_auditorExportPage_v1`.

Escalation controls: auditor cannot call admin keys (NOT_ADMINISTRATOR), cannot grant/revoke/list, self-grant refused, non-admin grant refused, past/over-90-day/missing expiry refused, unknown payload fields refused, second live grant refused until revoked, replay idempotent (a replay never revives a revoked grant), client-claimed scope/class/export/account/grantId ignored, cross-installation entries never match, erased pseudonym never matches and cannot be assigned.
Identity erasure: the auditor ledger is scanned (counted with role entries) and scrubbed by the identity-erasure service; entries stay as history and grant nothing.
Audit events (console marker `[FT_ENTERPRISE_AUDIT]`, pseudonym only): AUDITOR_GRANT_CREATED, AUDITOR_GRANT_REFUSED, AUDITOR_GRANT_REVOKED, AUDITOR_ACCESS_USED, AUDITOR_ACCESS_DENIED, AUDITOR_EXPORT_RESPONSE.

## 4. Known limitations
- Campaign scope applies only to the decisions list. Hosted behaviour of the gadget for non-admins is unverified. Remediation-history in a delegated pack is empty until a viewer-authorised issue read is wired. Audit events go to the log marker (no persisted audit store in this slice). Row DTOs show finding and project ids exactly as an administrator sees them.

## 5. Entitlement classification of the auditor keys (R76G, reviewed individually; `licenceLapsePolicy.ts`)
The auditor guard performs no licence read; the lapse class is the declared policy and, for administrator keys, the enforced one. After a lapse (expired, inactive, stale, never licensed, malformed): existing evidence access, verification, export, revocation and scope REDUCTION stay available; NEW grants need a valid entitlement. Scope expansion and grant extension do not exist as operations: they are only possible as a new grant, which is entitled.

| Key | Class | Reason |
|---|---|---|
| ft_auditorGrant_v1 | NEW_PAID_WORK (registry feature AUDIT_HISTORY, capability VIEW_AUDIT_HISTORY) | creates new delegated access (also the only route to expansion/extension) |
| ft_auditorRevoke_v1 | FREE_FLOOR | only reduces access |
| ft_auditorScopeReduce_v1 (new) | FREE_FLOOR | atomic revoke + strictly narrower grant, same expiry; never a paid action |
| ft_auditorGrantList_v1 | EVIDENCE_ACCESS | lists stored grants |
| ft_auditorMyAccess_v1 | EVIDENCE_ACCESS | own stored grants |
| ft_auditorSnapshots_v1 | EVIDENCE_ACCESS | stored snapshot read |
| ft_auditorPacks_v1 | EVIDENCE_ACCESS | stored pack inventory |
| ft_auditorAudit_v1 | EVIDENCE_ACCESS | stored audit history |
| ft_auditorDecisions_v1 | EVIDENCE_ACCESS | stored decisions |
| ft_auditorRemediation_v1 | EVIDENCE_ACCESS | stored remediation records |
| ft_auditorExportOpen_v1 / _Page_v1 | FREE_FLOOR | export of stored evidence in every licence state incl. never licensed (EVIDENCE_EXPORT would refuse LICENSE_UNDEFINED) |

The four other export keys: `ft_exportInventorySnapshot_v1`, `ft_getConfigDocumentation_v1`, `ft_downloadBriefing_v1` read stored records only (proved: zero Jira calls, queue pushes and writes in all six licence states). `ft_getReviewReport_v1` was found to start LIVE Jira reads (the filters-and-dashboards section) inside the export: split in R76G. The stored sections are free floor; the live section is generated only when a NEW_PAID_WORK decision is allowed (entitled, fresh) and is otherwise declared `NOT_AVAILABLE: LIVE_ANALYSIS_NOT_PART_OF_STORED_EXPORT`. All four are FREE_FLOOR in the lapse table. Tests: `tests/runtime/acceptance/35_export_keys_free_floor_r76g.test.ts`, `36_scoped_export_hostile_r76g.test.ts`, `tests/domain/enterprise/exportScope.test.ts`, `scopedExtract.test.ts`.
Not changed (outside this slice, noted): `ft_getSharingInventory_v1` is classified EVIDENCE_ACCESS yet reads Jira live.

## 6. Scope reduction
`ft_auditorScopeReduce_v1` (administrator, any licence state, switch OFF allowed): classes subset, campaigns no wider, export cannot be added, expiry unchanged, at least one dimension strictly narrower; widening and no-ops are refused (`SCOPE_WIDENING_REFUSED`, `NOT_A_REDUCTION`). It revokes the old grant and appends a new grant id in one compare-and-set, so export sessions bound to the old grant end at their next page. jira:globalPage candidate: docs/enterprise/G20_GLOBALPAGE_CANDIDATE.md on branch `feature/auditor-globalpage-r76g` (not merged).

## 7. Non-administrator entry point (non-production variant only)
The shipped manifest has the dashboard gadget and an administrator page; neither is an entry point for a person who is not a Jira administrator, so G20 stays OPEN in the shipped product. The variant `auditor-global-page` (`tools/variants/variants.json`, `variants/auditor-global-page/`) adds ONE `jira:globalPage` module that serves the same UI resource and resolver (no new scope, permission, external address, adapter or overlay). Evidence class: LOCAL_PROVEN (`tests/runtime/acceptance/45_auditor_global_page_ui_g20.test.ts` drives the real UI through the real resolver as a non-administrator; `tests/release/auditorGlobalPageVariantG20.test.ts` pins the manifest delta). NOT proven: that Jira renders the module for a non-administrator, the module key and route semantics (`forge lint`), and the flag `ENTERPRISE_AUDITOR_ACCESS=ON` on a non-production app. Adding the module to the shipped manifest is an owner decision.
