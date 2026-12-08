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
4. **Export disclosure.** The pack is not filterable per evidence class or campaign, and rest-of-pack issue-level gating is the open item 10-12 of DELEGATED_EXPORT_ACCEPTANCE.md. So export is only grantable with all four classes and no campaign restriction, and an administrator grants it knowingly. A delegated exporter is never treated as administrator for the remediation-history section (VIEW_EVIDENCE is never allowed to the delegate), so that section is the viewer-scoped subset (empty until a viewer-authorised Jira read is wired). `EXPORT_DELEGATION_ENABLED` stays false for the administrator path; the auditor path passes `delegation: true` explicitly and only after the grant check.
5. Hosted proof of all of the above, and an update of the LICWIRE (95), REACH (94) and registry inventories: this change adds 11 enterprise keys (105 total).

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
