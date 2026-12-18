# Operational intelligence on the common control engine (R77 OPINTEL)

Evidence class: LOCAL_PROVEN (unit and in-memory runtime tests on branch `dev/r77-opintel`, cut from `dev/r77-write-caps` eacb9fec). Not hosted, not customer-observed, not integrated. Nothing here changes Jira: manifest scopes are unchanged (`read:jira-user`, `read:jira-work`, `storage:app`), there is no new permission, no egress and no customer data in any fixture.

## 1. What already existed (read at eacb9fec, reused, not rebuilt)

| Capability | Existing code | State |
|---|---|---|
| Automated configuration inventory / documentation | `inventoryService`, `domain/enterprise/inventory/{inventory,documentation,report}.ts`, extended datasets (flag `ENTERPRISE_EXTENDED_DATASETS`, scope-gated) | core lists complete; extended datasets NOT_PERMITTED on the shipped manifest |
| Continuous monitoring / drift | `domain/enterprise/drift/driftEngine.ts` (`computeDrift`), `diffInventory`, `continuous-drift/*` (legacy), pump steps `E`/`B`, `extendedComparison.ts` | on-demand and exception-ledger drift; **no typed recommendation, no stored inventory-pair detection** |
| Configuration health / technical debt | `configHealthRules.ts` (deterministic rules, UNKNOWN/NOT_COMPARABLE), `health.ts`, `healthPriority.ts` | leads only, no proposal object |
| Dependency / change impact | `health.ts` `dependencyView` (schemes, groups, roles to projects), `changePlan.ts`, `governedChangePlan.ts` (plan from a diff) | no impact analysis for field, screen, workflow |
| Duplicate / unused identification | `configHealthRules.ts` (name duplicates, unused screen schemes, workflows not a scheme default), `fieldCandidates` | leads; no safety gate, no approvable object |
| Effective access | `access/accessIntelligence.ts`, `grantAnalysis.ts`, `ft_getEffectiveAccess_v1` (nested groups, issue security, membership stay NOT_EVALUATED) | view only; no remediation proposal |
| Recurring access reviews / recertification | `campaigns/*` (campaign state machine, recurrence of the campaign), `decisions/*` (CONFIRM_ACCESS, REVOKE_REQUESTED outcomes, verification outcomes) | per-campaign; **no per-entitlement state across cycles** |
| Licence utilisation | `access/utilisation.ts`, `finance/licenceReview.ts` (owner-priced POTENTIAL range), `finance/realisedSavings.ts`, `platform/licenceWaste.ts` (fixture contract) | counts and owner-priced arithmetic; no review item |
| Governed writes | `writes/*` (separate lane, not touched) | domain layer, BLOCKED_BY_PERMISSION_DECISION |
| A common DISCOVER..MONITOR recommendation lifecycle | none (each feature had its own ad hoc state) | **gap closed here** |

## 2. What this slice adds (all under `src/domain/enterprise/opintel/`, pure; plus two infra files)

| Module | Purpose |
|---|---|
| `controlEngine.ts` | ONE typed recommendation lifecycle: `Proposal` (hash-bound, immutable, person data refused) and `Lifecycle` states PROPOSED, APPROVED, REJECTED, EXPIRED, HANDED_OFF, EXECUTED_UNVERIFIED, EXECUTION_FAILED, VERIFIED, VERIFICATION_FAILED, PROVEN, MONITORING, REGRESSED mapped to DISCOVER, ANALYSE, RECOMMEND, APPROVE, EXECUTE, VERIFY, PROVE, MONITOR. Producers cover DISCOVER to RECOMMEND; the engine adds the later stages and a `GovernedWriteHandoff` for the separate governed-write lane (approved by a different person, bound to `proposalHash`, executable intents only, review-only never). Every function returns `{ok:true,...}` or `{ok:false, code, detail}`. |
| `driftRecommendations.ts` | Maps the output of the EXISTING `diffInventory` and `computeDrift` into recommendations: removed object to RESTORE, changed attribute to REVERT, widened access to NARROW_ACCESS, additions and purged trash to review only. Not-comparable sections produce nothing and are listed. At most 25 per detection with the exact omitted count. |
| `changeImpact.ts` | Impact for FIELD, SCREEN, WORKFLOW, PERMISSION_SCHEME from stored data only. Facts are OBSERVED (projects using a scheme, exposure and group holders; schemes whose default workflow is this workflow); counts that cannot be attributed are UPPER_BOUND_UNATTRIBUTED; every report lists the surfaces not read. A review-only hold recommendation exists only when a dependent was observed. |
| `duplicateUnused.ts` | `CleanUpProposal`: the step from a health-rule LEAD to an approvable proposal. An executable CLEAN_UP needs all of: a usage rule (never a name-duplicate rule), FINDING now, FINDING in the previous capture too, not protected or a platform default. Everything else is a REVIEW_ONLY item naming the failed check. `executes: 'NEVER_BY_THIS_MODULE'`, `savingClaimed: false`. |
| `accessRemediation.ts` | Proposals from the stored grant analysis (reuses `rowsOfProject`): anyone/any-logged-in exposure to NARROW_ACCESS with the exact one-grant change request; any-logged-in browse, group administer and user grants to review only. Always `effectiveAccessComplete: false` and the fixed NOT_EVALUATED list. |
| `recertification.ts` | Per-entitlement state across cycles over the existing decision outcomes (CONFIRM_ACCESS, REVOKE_REQUESTED, ACCEPT_RISK, DEFER): NEVER_CERTIFIED, CERTIFIED, DUE, OVERDUE, REVOKE_PENDING, REVOKE_VERIFIED, REVOKE_NOT_EFFECTIVE, DEFERRED, RISK_ACCEPTED, NO_LONGER_PRESENT; next-cycle candidates and due time; revoke recommendations. A revocation is VERIFIED only by a LATER observation from a COMPLETE evaluation showing absence. |
| `licenceInactivity.ts` | Measured inactive accounts (account state reported by Jira), seat figures only from a COMPLETE `licence` dataset, optional activity measure only when it covers every holder and the window covers the threshold. `savings.realised = 'NONE_CLAIMED'`, `savings.potential = 'NOT_COMPUTED'`; review-only recommendation. |
| `infra/enterprise/opintelStore.ts` | Create-only versioned storage in the EXCEPTION_LEDGER family (`rec:` sub-prefix: retention, deletion and export coverage unchanged); every read re-verifies the proposal hash and reports INVALID with the key. |
| `infra/enterprise/opintelDriftStep.ts` | Scheduled/queued detection: runs inside the existing pump step `E.evaluateExceptions` (same feature switch `exceptionEvaluation`, same system capability, paid tier, monitoring opt-in; there is NO second scheduler and no new tier row or switch, because the stored switch record is validated against an exact key set). It reads the newest TWO stored inventory snapshots, runs `diffInventory`, stores recommendations create-only with the newer snapshot's time as proposal time (re-run after a crash rebuilds identical ids), and writes a pair marker last. |

## 3. Rules that are tested as negative controls

* Identification is never remediation. `countsAsRemediation` is true only after an independent read-back taken after the execution, whose condition holds, on an APPLIED execution. Proposal, approval, handoff and an unverified execution give `remediation.claimed = false`; a PARTIAL execution can only fail verification; a regression removes the claim. `summarise` keeps identified, approved, executedUnverified and remediatedVerified apart.
* Self-approval, non-person approver, a SYSTEM_JOB approver, an expired proposal, a tampered proposal (hash re-verified on every transition and every read), a receipt for another proposal, an execution earlier than the approval, a non-independent read-back are refused with named codes.
* Person data: text shaped like an account id or e-mail cannot enter a proposal; the producer counts the refusal (`refused`), it does not drop it silently. (Found while testing: a 24-hex digest in a subject id is shaped like a legacy account id and was refused; subject ids use 20 hex characters.)
* Missing or incomplete data is UNKNOWN / NOT_COMPARABLE / INSUFFICIENT_DATA / NOT_EVALUATED, never an empty result and never "safe", "unused" or "no exposure".
* The domain modules contain no infra import, no Forge import, no clock read and no Jira or write verb (pinned by a source scan). The scheduled step is read-only on Jira and writes only recommendation and marker records.

## 4. Limitations (stated, not hidden)

* No resolver, gadget screen or export is registered for any of this. The capabilities are domain functions plus the scheduled detection and the store; a customer cannot reach them yet. Registering resolver keys is a separate change (entitlement table, lapse class, audited keys, caller classification).
* Only INVENTORY drift is wired into the schedule. Access drift (`computeDrift` over two committed runs) is mapped by `recommendFromDrift` and tested, but the pump passes `accessDrift: null`.
* Only the inventory sections the existing diff covers (fields, trashed fields, group catalogue, issue types, schemes) are recommended. Extended datasets (workflows, screens, contexts) are compared by the existing flag-gated `extendedComparison` and are not turned into recommendations here.
* EXECUTE is not implemented in this lane. The handoff is a typed request for the separate governed-write lane (branch `dev/r77-opexec-governed-writes`); whether a capability exists for a given intent, holds the scope or accepts the target is decided there. An `anyone` grant removal may be refused there (its holder type is not in the permission-scheme capability).
* Change impact is bounded by what is stored: which screens hold a field, which screen schemes hold a screen, issue-type mappings and project-to-workflow-scheme use are NOT stored, so those parts are upper bounds or not-read surfaces. Automation, filters, boards, dashboards, apps and issue data are never read.
* Duplicate-name leads are never executable. A passing clean-up gate still does not prove an object is unused.
* Recertification state needs decisions and presence observations supplied by the caller; no collector for presence observations was added. Group membership, nested groups and issue-level security stay NOT_EVALUATED, so per-person effective access is not established.
* Licence: "inactive" means the account state Jira reports (deactivated), which normally holds no paid seat. Last-active and billing data are not read, so an active-but-unused account is not measurable and no cost or saving statement exists.
* Hosted behaviour (Forge scheduled-invocation budget, KVS limits) is UNVERIFIED; the in-memory KV used by the tests is not the Forge KVS.

## 5. Requirement mapping (LOCAL_PROVEN only; identification is not counted as remediation)

Rows are appended as ADDENDUM rows against the existing IDs XP03, XP04, XP06, XP07, XP08, XP13 and G17. None claims remediation, hosted proof or customer reachability.
