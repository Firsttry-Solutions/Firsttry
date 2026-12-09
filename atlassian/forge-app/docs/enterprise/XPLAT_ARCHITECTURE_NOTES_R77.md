# Cross-platform architecture notes (R77) — DESIGN ONLY

No provisioning, no registration, no manifest change, no spend. Labels: DOCUMENTED / INFERRED / UNKNOWN. Sources: firsttry-private/r77/xplat_*.md (live pages were not re-fetched; verify before reliance).

## A. Azure DevOps: external backend a browser-run extension would need

Why a backend at all (INFERRED from DOCUMENTED facts): Azure DevOps web extensions run in a sandboxed iframe in the user's browser and cannot run server code (DOCUMENTED, extensibility overview). FirstTry's value (scheduled collection, hash-chained store, signed export, retention beyond the platform's 90-day audit window) needs durable server-side state and a signing key that must not live in a browser. The extension data service (`vso.extension.data`) might hold small documents; its limits are UNKNOWN and it is not tamper-evident or signing-capable.

```
Customer's browser (ADO hub page, extension iframe)       FirstTry backend (NOT PROVISIONED)
  - SDK gets a short-lived app token for the org   ----->  /collect   (token in Authorization; org id in path)
  - UI only: shows status, triggers export                  - validates token with the platform, binds org scope
                                                            - runs the neutral CollectionAdapter against ADO REST (server-to-server, token from the call)
                                                            - pseudonymises (per-org HMAC key), writes EvidenceRecords to an append-only store
                                                            - hash chain + signing (key in a managed KMS, never in the extension)
                                                            - /export  -> format-5-style pack, offline verifier unchanged
```
Decisions required from the owner before any build: hosting location and residency (ADO has eight data geographies, DOCUMENTED; a single-region backend creates a processor and transfer question the Forge model avoids); who is processor; key custody; whether the OAuth model (Entra OAuth; ADO OAuth registrations stopped in 2025, DOCUMENTED) or per-call extension tokens are used (UNKNOWN which works for server-side calls); licence service and billing (Microsoft provides no billing for ADO extensions, DOCUMENTED; 3% only via a separate Marketplace SaaS offer, DOCUMENTED); tenancy isolation; incident response and DPA templates (r77 proc2 packs exist). Every item is spend or external commitment: none is started. Browser-only alternative (no backend, no persistence, read-only live view like the StrideAI precedent) is feasible but cannot produce signed multi-year evidence (INFERRED).

Scope sketch for a read-only extension (INFERRED from scope tables; confirm each in live docs): `vso.project`, `vso.graph`, `vso.memberentitlementmanagement`, `vso.auditlog`; security namespace reads need the ACL read permission (exact read-only scope name UNKNOWN). Whether these avoid the high-privilege flag is UNKNOWN.

## B. Confluence: manifest-variant (DOCUMENT ONLY; `manifest.yml` is not modified, TESTED by a test that asserts no Confluence text in it)

Current baseline (MEASURED): modules `jira:dashboardGadget`, `jira:adminPage`, `scheduledTrigger`, `consumer`, `function`; scopes `read:jira-user`, `read:jira-work`, `storage:app`.

```diff
 permissions:
   scopes:
     - read:jira-user
     - read:jira-work
     - storage:app
+    # Candidate Confluence read scopes (granular). Each must be confirmed against the live scopes reference and minimised on a throwaway site:
+    - read:space:confluence               # DOCUMENTED: list spaces
+    - read:space.permission:confluence    # DOCUMENTED scope name; whether it (or read:space:confluence) authorises GET /spaces/{id}/permissions: UNKNOWN, confirm
+    - read:group:confluence               # INFERRED: group list / members (classic alternatives: read:confluence-groups, read:confluence-user)
+    - read:user:confluence                # INFERRED: member lookup
+    # Later increments only, NOT in the first variant:
+    #   read:audit-log:confluence (DOCUMENTED, needs Confluence admin), read:page:confluence + read:content.restriction:confluence (page restrictions)
 modules:
+  confluence:spacePage:                   # DOCUMENTED module; a global admin surface (confluence:globalSettings) is INFERRED, verify in the module reference
+    - key: firsttry-evidence-confluence
+      title: "FirstTry Evidence"
+      resource: govGadget2141             # reuse of the existing UI bundle is INFERRED to need a Confluence-aware resolver
+      resolver:
+        function: get-status-snapshot-fn
```
Consequences (INFERRED from Forge norms; the repository's own B4 note already treats scope changes this way): adding product scopes or modules is a permission change that prompts admins to approve a major version across the whole Jira install base; this may depress upgrades (UNKNOWN). Collection would run through the existing queue/consumer plane using `asApp` calls from the same function family; a user-permission read model may hide spaces (completeness UNKNOWN until tested). Whether Confluence can sit under the same Marketplace listing and licence is UNKNOWN and tied to blocker B2. `forge lint` with the public app id is mandatory before any such manifest (R68 gate). No part of this is applied or approved.

## C. GitHub adapter notes (DEFER; design only)

| Contract element | GitHub source | Notes |
|---|---|---|
| `ResourceRef` CONTAINER | repository (`github.repo`, id = numeric repo id), organisation (`ORGANISATION`) | node ids and numeric ids both exist; use the numeric id as identity (INFERRED) |
| GROUP | team (`github.team`, id numeric) | nested teams exist (INFERRED) |
| `PermissionFact` | repo collaborators + team repo permissions (role names pull/triage/push/maintain/admin), org membership role, branch-protection and ruleset facts | role-based, not bitmask: `permission` carries the role, grantKind DIRECT/GROUP/INHERITED (org base permission) |
| `PlatformActorRef` | login and numeric user id | logins are rename-able and personal; derive from the numeric id, never store the login |
| Audit events | `GET /orgs/{org}/audit-log` | DOCUMENTED: Enterprise Cloud only; ~3 months default; Git events 7 days; GitHub App support for the endpoint UNKNOWN |
| Auth | GitHub App installation tokens (short-lived) from a vendor backend; webhooks | DOCUMENTED model; needs hosted backend |
| Data residency | UNKNOWN (github.com default US; data-residency offering exists) | backend creates its own position |
| Impossible or unknown | read-only evidence of org-level admin settings beyond "Administration: read" breadth; effective permission across enterprise policies; audit log for non-Enterprise orgs | paid listing needs 100 installations first (DOCUMENTED) |

## D. Entra ID adapter notes (DEFER / NO-GO standalone; design only)

| Contract element | Microsoft Graph source | Notes |
|---|---|---|
| CONTAINER / ORGANISATION | tenant, application, administrative unit | |
| GROUP / ROLE | `groups`, directory roles, PIM role assignments | role assignment facts (eligible vs active) have no direct analogue in `grantKind`: would need an `ELIGIBLE` kind (contract change) |
| `PermissionFact` | role assignments (`roleManagement/directory`), app role assignments, OAuth2 permission grants | |
| `PlatformActorRef` | object id (GUID), never UPN or mail | |
| Audit events | `auditLogs/directoryAudits`, sign-ins | DOCUMENTED retention 7 days (Free) / 30 days (P1/P2) unless exported |
| Auth | multi-tenant app registration, admin consent, `AccessReview.Read.All`, `AuditLog.Read.All`, `Directory.Read.All` (application permissions need tenant admin consent, DOCUMENTED) | heaviest trust ask of all candidates |
| Data residency | tenant geography; backend residency UNKNOWN | |
| Impossible or not recommended | creating or reading access reviews without the customer's ID Governance licence (DOCUMENTED: licence required for the native feature); a sustainable standalone offer against Microsoft's own access reviews | use only as an enrichment source for Azure DevOps evidence if customers ask (INFERRED) |
