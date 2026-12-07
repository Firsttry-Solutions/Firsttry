# Traceability E01 to E16 on the integrated runtime (R67 checkpoint of R66, updated R68)

**R68 delta** (67 keys, 7 modules): B2 DONE (sharded run exports to a format 5 pack the offline verifier accepts; grants NOT_EVALUATED; runs above 40 chunks per dataset unavailable), B3 DONE (real governance readers), B6 DONE (`ftgov` declared, delete-all enumerates and proves governance cells), B4 DONE (`@forge/events` 3.0.11 bound; real queue HOSTED_UNVERIFIED), E06 DONE (`ft_createPolicyVersion_v1`, `ft_listPolicyVersions_v1`, and the authored policy selected for the scheduled evaluation: `ft_selectEvaluationPolicy_v1`, `ft_getEvaluationPolicy_v1`; versioned, hash-linked, audited, fallback to the default WITH the reason recorded), E14 evidence-to-objective map DONE as an evidence map only (`ft_getControlEvidenceMap_v1`; no framework, no score, no certification). **B1 DELIVERED (R68 follow-up)**: the admin-initiated FULL collection stores permission schemes, the project-scheme mapping and project roles as sharded datasets; campaigns, decisions (verification) and the format 5 export read the committed sharded run through one materialiser (`shardedSnapshot.ts`); `tests/runtime/acceptance/08_sharded_lifecycle.test.ts` runs sharded collection -> campaign -> assignment -> decision -> independent approval -> exception -> remediation -> verification -> format 5 export verified offline with no legacy snapshot. **Stated limit**: the FULL admin collection continues in 15 s UI slices inside the job deadline; large and xl sites are NOT validated on this path (the supported way for them stays the scheduled collection, which has no per-project grants). **ID-1 gap closed**: erasing an actor link unattributes the governance record (`actorErasure.ts`: actor -> NONE, hash and lineage unchanged, proven by `tests/runtime/identityErasure.test.ts`).

**Additive references (the 139-row matrix above is unchanged):** permanent product objective `PRODUCT_OBJECTIVE_4000.md`; extension requirements X01-X20 `REQUIREMENTS_EXTENSION_X01_X23.md`; repository rules `CLAUDE.md` (repo root, includes the PERMANENT PRODUCT OBJECTIVE section).

**Objective-4000 slices (additive; hosted evaluation required):** UX-001 job guidance (`collection/jobGuidance.ts`) is in the output of `ft_startCollectionJob_v1`, `ft_getCollectionJobStatus_v1` and `ft_getCollectionStatus_v1` and is rendered by the admin gadget (`CollectionGuidancePanel.ts`, mounted by `main.ts`; role=status, keyboard-reachable refresh, words plus symbol; local jsdom proof only, no hosted or assistive-technology test). UX-002 first-run preflight: `ft_getCollectionPreflight_v1` (`collection/preflight.ts`, reuses the status computation, no Jira call, Jira data access stays UNKNOWN); **not yet rendered in the gadget**. Slices 2-5 and intelligence (`inventory` module, 9 keys: the six below plus `ft_getDependencyImpact_v1`, `ft_getDriftMonitor_v1`, `ft_getHealthQueue_v1`; tests `11_intelligence`, capacity `12_inventory_capacity`, see `INVENTORY_CAPACITY_R68.md`): `ft_getEffectiveAccessReview_v1`, `ft_getHygieneView_v1`, `ft_collectInventory_v1`, `ft_listInventorySnapshots_v1`, `ft_getInventorySnapshot_v1`, `ft_diffInventory_v1` (tests `10_inventory`, `inventory/inventory.test`; panel `ReviewPanel.ts`, on request only). Snapshots are POLICY_EVAL records plus a small index under the reserved id `_inventory-index`; field and trashed-field lists are stored as chunks in the existing sharded format (no record-size limit); the read is resumable across invocations (5,000 and 12,000 fields COMPLETE in 3 and 6 invocations in the harness); hosted UNVERIFIED. No new scope. Format 5 export from the gadget (`ExportAction.ts` over the existing `ft_exportOpen_v1` / `ft_exportPage_v1` and the client assembler; verified offline in `13_first_run`; hosted UNVERIFIED), hosted readiness list `HOSTED_ACCEPTANCE_READINESS.md`, resumable inventory read, first-run guide (`ft_getFirstRunGuide_v1`, `FirstRunPanel.ts`, `13_first_run`) and denial next steps added. Batch (groups catalogue, issue types, schemes in the inventory; saved review views; before/after report; inventory file export, integrity check and cross-site readiness comparison; user and licence data availability list; tests `14_catalogs`, `15_transfer`, `16_views_report`, `reviewToolbar.dom`; `ReviewToolbar.ts`). Control keys: 67 enterprise keys. Verification of the inventory batch: full vitest 458 files, 6365 passed locally; in CI the unit tests passed (458 files, 6365) but the exact-SHA job 3cb3342f hit the 30-minute job limit inside the audit step on a slow runner and was cancelled, so CI proof is taken from the re-triggered SHA recorded in the evidence ledger.



Scope: what is **reachable through a registered resolver key** on branch `enterprise/integration-r67`, proven by which test, and its honest status. Code that exists but is not
reachable counts as **NOT DELIVERED**. Source of the E-scope: `r64_requirements_traceability_matrix.md` section 1. Nothing here was run hosted: every status is local and
**HOSTED_UNVERIFIED**. No scope, module, dependency or egress was added (see "Manifest and dependencies").

Status words: `LOCAL_PROVEN` (reachable, hostile paths tested in the harness), `PARTIAL` (reachable, with a stated missing piece), `BLOCKED(<piece>)` (cannot run end to end,
the missing piece named), `NOT DELIVERED` (no reachable key or only unreachable code).

## E-level table (16 rows)

| E | Scope | Registered keys (of the 45; 5 modules) | Tests | Status | Missing piece / limit |
|---|---|---|---|---|---|
| E01 | Access intelligence | shipped `ft_runAccessIntelligence_v1` and the other shipped keys (unchanged, `shippedBundleUnchanged`); `ft_startCollectionJob_v1`, `ft_getCollectionJobStatus_v1`, `ft_getCollectionStatus_v1` | `acceptance/01_collection`, `04_capacity`, `integration/shippedBundleUnchanged` | **PARTIAL** | the sharded plane collects SHALLOW datasets only (users, projects, permission schemes); the deep per-project grants evidence is not in it. Administrator-started collection commits for small and medium only (queue continuation BLOCKED(approval)) |
| E02 | Coverage assurance | `ft_getCollectionStatus_v1`, `ft_storagePublishStatus_v1`, `ft_getGovernanceDashboard_v1` | `01_collection` (coverage per dataset, never asserted complete), `03` (dashboard states coverage, no score) | **LOCAL_PROVEN** | none in the harness |
| E03 | Continuous monitoring | `ft_setCollectionFlags_v1` (opt-in, kill switch; paid), hourly pump (maintenance: reconcile drafts, expire exceptions, re-evaluate, advance recurrences), `ft_storageReconcileDrafts_v1` | `01_collection` (opt-in OFF, kill switch, unlicensed), `04_capacity` | **BLOCKED(approval of `@forge/events`)** | measured: in the shipped configuration the pump admits a job and nothing runs it (0 Jira calls, job ABANDONED/EXPIRED after 72 h). With a stand-in queue the architecture commits all four classes (`CAPACITY_ACCEPTANCE_R66.md`) |
| E04 | Drift detection | evaluation after a scheduled run (POLICY_EVALUATION, DRIFT records); `ft_listGovernanceRisks_v1` (paid, COMPARISON_DRIFT) | `03` (scheduled evidence is NOT_COMPARABLE, never a baseline), `reporting/runtimeE` | **PARTIAL** | drift of scheduled runs depends on scheduled collection (E03 blocked); the risk list is reachable but not exercised on a real scheduled history |
| E05 | Risk intelligence | `riskStatus` in `ft_getItemStatus_v1` / `ft_getOutcomeEvidenceRow_v1`, `ft_listGovernanceRisks_v1` | `02_governance`, `decisionsLifecycle` | **PARTIAL** | no prioritisation surface; no composite score by design |
| E06 | Policy management | `ft_createPolicyVersion_v1`, `ft_listPolicyVersions_v1`, `ft_selectEvaluationPolicy_v1`, `ft_getEvaluationPolicy_v1`; the scheduled evaluation resolves the selected authored version per run (`evaluationPolicy.ts`) | `07` (authoring, selection, scheduled run evaluated under the authored policy, tamper falls back with reason) | **LOCAL_PROVEN** | selection entries are immutable and hash-linked under the reserved policy id `_evaluation-selection`; hosted behaviour UNVERIFIED |
| E07 | Access review campaigns | 12 `ft_camp*` keys (templates, create, materialize, transition, assign, revise, advance recurrence, progress, completion, integrity, lists) | `runtimeC/campaignsModule`, `02_governance`, `03` (B1 pinned) | **LOCAL_PROVEN over the stored legacy snapshot** | campaigns read evidence ONLY from the stored legacy snapshot: Collection -> Campaign on the SAME committed sharded evidence is **BLOCKED B1** (pinned `it.fails`) |
| E08 | Review decisions and approval | `ft_recordDecision_v1`, `ft_recordApproval_v1`, `ft_queryHistory_v1`, `ft_getItemStatus_v1`, `ft_getOutcomeEvidenceRow_v1`; **delegated roles `ft_assignRole_v1`, `ft_revokeRole_v1`** | `02_governance`, `05_delegation`, `decisionsHostile`, `decisions/delegation` | **LOCAL_PROVEN with SYNTHETIC actors** | real identity persistence is **BLOCKED(identity approval ID-0..ID-4)**: with `ENTERPRISE_IDENTITY_PERSISTENCE` OFF (default) every person-attributed write is refused `IDENTITY_PERSISTENCE_NOT_APPROVED`. Same B1 evidence-source limit as E07 |
| E09 | Segregation of duties | the approval separation hook, `checkRoleSlotSeparation`, role-slot grant refusal | `02_governance` (self-approval refused), `05_delegation` (same actor across slots), `decisions/delegation` | **LOCAL_PROVEN** | default SEPARATION_REQUIRED; single administrator only by explicit opt-in with the permanent disclosure flag |
| E10 | Exception management | `ft_createException_v1`, `ft_renewException_v1`, `ft_revokeException_v1`, `ft_getExceptionRegister_v1`; pump step expire-due | `02_governance`, `decisionsLifecycle`, `03` (A5: expired exception with open risk is RISK_ACCEPTED_EXPIRED_OPEN) | **LOCAL_PROVEN** | maximum 90 days, mandatory expiry, renewal is a new superseding record |
| E11 | Remediation management | `ft_saveRemediation_v1`, `ft_listRemediation_v1` | `02_governance`, `decisionsHostile` (90-day maximum, OVERDUE derived) | **LOCAL_PROVEN** | read-only against Jira by design |
| E12 | Verified remediation | `ft_submitVerification_v1`; pump step re-evaluate | `02_governance` (verified, then REGRESSED reopens), `decisionsLifecycle` | **LOCAL_PROVEN over the stored legacy snapshot** | freshness 24 h never verifies by itself; same B1 limit |
| E13 | Audit evidence management | `ft_exportOpen_v1`, `ft_exportPage_v1` (paid, format 5), `ft_storageDeleteRuns_v1`, `ft_storageRunRetention_v1`, offline verifier | `03` (formats 2, 3, 4, a built 5 verify; one byte fails; raw expired refuses), `01`, `04` (run deletes DELETED_PROVEN) | **PARTIAL** | export of a committed SHARDED run is **BLOCKED B2** (no format-4 evidence document can be built from shallow sharded datasets), pinned `it.fails` |
| E14 | Compliance control mapping | `ft_getControlEvidenceMap_v1` (evidence-to-objective map only) | `07` | **LOCAL_PROVEN as an evidence map; not a certification** | no framework named, no score, no pass/fail; the claims guard is tested |
| E15 | Governance dashboard (no composite score) | `ft_getGovernanceDashboard_v1`; `ft_listGovernanceCampaigns_v1`, `_Decisions_v1`, `_Exceptions_v1`, `_Remediation_v1`, `_Audit_v1` | `03` (dashboard), `reporting/runtimeE` | **PARTIAL** | the real campaign, decision and governance-export readers are not built (**BLOCKED B3**): the lists answer NOT AVAILABLE, never zero (pinned) |
| E16 | Commercial licensing | `createLicensedAdminOnly` / `createCapabilityGuard` on every paid key; `app.licensing.enabled` stays OFF | `runtimeF/authRuntime`, `registrationGate`, `01` (UNLICENSED), `02` (LICENSE_REQUIRED), `04` (0 calls unlicensed) | **LOCAL_PROVEN for enforcement; activation BLOCKED** | nothing was activated; activation needs the owner's Marketplace decision |

**Counts (16):** LOCAL_PROVEN 8 (E02, E06, E09, E10, E11, E14 as an evidence map, E16 for enforcement, and E08 with synthetic actors), LOCAL_PROVEN over the legacy evidence source 2 (E07, E12), PARTIAL 5 (E01, E04,
E05, E13, E15), BLOCKED 1 (E03), NOT DELIVERED 0. Of the 16: reachable end to end from collection to export on sharded evidence: **local proof in `08`**.

## Registered keys (45) by module, class, capability

storage 4 (all ADMIN free floor): `ft_storageDeleteRuns_v1` (DELETE_EVIDENCE), `ft_storagePublishStatus_v1` (VIEW_EVIDENCE), `ft_storageReconcileDrafts_v1` (COLLECT), `ft_storageRunRetention_v1` (DELETE_EVIDENCE).
collection 4: `ft_getCollectionJobStatus_v1`, `ft_getCollectionStatus_v1`, `ft_startCollectionJob_v1` (ADMIN), `ft_setCollectionFlags_v1` (ADMIN_LICENSED, CONFIGURE).
campaigns 14: 7 ADMIN_LICENSED writes (MANAGE_CAMPAIGNS, person-attributed except advance recurrence) and 7 ADMIN reads (VIEW_EVIDENCE).
decisions 14: ADMIN_LICENSED `ft_recordDecision_v1` (REVIEW), `ft_recordApproval_v1` (APPROVE), `ft_createException_v1` / `ft_renewException_v1` / `ft_revokeException_v1` (MANAGE_EXCEPTIONS), `ft_saveRemediation_v1` / `ft_submitVerification_v1` (MANAGE_REMEDIATION), `ft_assignRole_v1` / `ft_revokeRole_v1` (CONFIGURE); ADMIN reads `ft_getExceptionRegister_v1`, `ft_getItemStatus_v1`, `ft_getOutcomeEvidenceRow_v1`, `ft_listRemediation_v1`, `ft_queryHistory_v1`.
reporting 9: ADMIN `ft_getGovernanceDashboard_v1`; ADMIN_LICENSED `ft_exportOpen_v1`, `ft_exportPage_v1` (EXPORT_PACK_V5), `ft_listGovernanceAudit_v1` (VIEW_AUDIT_HISTORY), `ft_listGovernanceCampaigns_v1` / `_Decisions_v1` / `_Exceptions_v1` / `_Remediation_v1` (VIEW_CAMPAIGNS), `ft_listGovernanceRisks_v1` (COMPARISON_DRIFT).
Every key is defined only through `registerEnterpriseModules` (scan test), carries a declared attribution (`enterpriseGaps` is empty) and every APPROVE key has a separation hook.
**Delegated capabilities** (one shared table, `DELEGATED_CAPABILITY_ROLE`): REVIEW, APPROVE, MANAGE_EXCEPTIONS, MANAGE_REMEDIATION, VIEW_CAMPAIGNS, VIEW_AUDIT_HISTORY are authorised
for a holder of the slot (stored assignment, read at issue time, no Jira administrator, no Jira call); every other key stays administrator-only.

## r64 matrix rows (139 rows in 10 groups): group level only

Re-labelling each of the 139 rows was not done in this checkpoint; the groups are mapped to the E-level evidence above. The r64 status counts are in its own section 6 and are not restated here.

| Group (rows) | Subject | Now reachable (key, test) | Not reachable |
|---|---|---|---|
| F (18) free baseline | shipped keys unchanged, floor never paywalled (`registrationGate`, `shippedBundleUnchanged`) | none new | deep per-project grants evidence in the sharded plane |
| C (14) coverage | coverage per dataset, verified-remediation classifier | `01`, `02`, `03` | none |
| D (11) drift | evaluation of scheduled evidence | `03` | depends on E03 (queue) |
| S (13) scheduling | opt-in, kill switch, pump, licence gate, hostile paths | `01`, `04` | execution of a scheduled job (queue not approved) |
| G (20) governance | campaigns, decisions, approvals, exceptions, remediation, verification, delegated roles | `02`, `05`, lane suites | readers over sharded evidence (B1), reporting readers (B3), real identity (ID-0..ID-4) |
| P (12) audit evidence | publication, deletion, retention, verifier | `01`, `03`, `04` | export of a sharded run (B2); delete-all coverage of governance entity cells (open, below) |
| M (7) mapping and dashboard | dashboard | `03` | control mapping (E14), reporting lists (B3) |
| L (18) licensing | enforcement | `runtimeF`, `01`, `02`, `04` | activation |
| X (16) privacy, security | per-invocation sealed context, synthetic actors only, no raw ids, tenant isolation | `runtimeF`, `05`, `decisionsHostile` | identity persistence (BLOCKED(identity approval)) |
| Q (10) quality gates | audit phases, secret scan, dependency audit, CI | verification section of the evidence file | hosted gates |

## Open blockers and decisions

- **B1** DELIVERED locally (see the delta above); hosted execution of the FULL admin collection on a real site is UNVERIFIED; large and xl FULL admin collection NOT validated.
- **B2** Export of a committed sharded run: the evidence-document port cannot be built from shallow sharded datasets.
- **B3** The campaign, decision and governance-export readers for the reporting module are not built; the lists say NOT AVAILABLE.
- **B4** Scheduled collection and queue continuation: BLOCKED(approval of `@forge/events`); measured, not guessed.
- **B5** Real actor identity: BLOCKED(identity approval ID-0..ID-4); `ENTERPRISE_IDENTITY_PERSISTENCE` default OFF; synthetic actors only in tests; the Forge-secret sealing provider stays behind the same approval.
- **B6** Governance cells and the `ftgov` question. DECISION: `ftgov` is **not** added to the manifest in this checkpoint. The `ftjob` entity can carry the cells (its `record` is
  `any`, `seq` is the conditional attribute, and `GovernanceEntityConfig` already maps entity and attribute names; `tests/runtime/governanceStore.test.ts` runs on the `ftjob`
  schema). What stays unresolved: (1) the production composition still names `ftgov`, so a hosted decision write would fail loudly on the missing entity; (2) the delete-all
  tool enumerates plain KVS prefixes, and entity-held governance cells are not enumerable by the `by-phase` index (rows without a `phase` are not in it); a `phase`
  value for governance rows plus an entity-listing step in the deletion coverage is the smallest fix. Until both are done, governance persistence in production is BLOCKED and
  delete-all would not reach decision records. Not implemented here because it changes the production composition and the deletion tool beyond this checkpoint's scope.

## Hostile paths (acceptance), where each is proven

Replay: `decisionsHostile` (same key and request replays, same key and other payload refused), `05_delegation` (grant and revoke replay), `01` (duplicate `clientRequestId`).
Truncated or legacy evidence: `03` (B1 pinned, raw expired), `campaigns/*` lane suites. Expired exception with open risk: `03` A5 and `02` (RISK_ACCEPTED_EXPIRED_OPEN). Corrupt export
chunk: `03` (one changed byte fails the offline verifier). Cross-tenant: `decisionsHostile` (foreign tenant), `runtimeF/tenantSurface`, `registrationGate`. Delegated reviewer without
administrator: `05_delegation`. Same actor across role slots: `05_delegation`, `decisions/delegation`. Revoked and stale authority: `05_delegation`, `decisions/delegation`.
Identity OFF: `02`, `decisionsHostile`. Unlicensed: `01`, `02`, `04`. Kill at every KVS write: `01`.

## Manifest and dependencies

`manifest.yml`: scopes unchanged (`read:jira-user`, `read:jira-work`, `storage:app` only); no new module beyond the R66 trigger and consumer; the `ftjob` entity of R66 is the only
entity added in R66; this checkpoint adds nothing (the `roles` control record lives inside `ftjob`). `package.json` and the lockfile: unchanged; no `@forge/events`. No web trigger.
