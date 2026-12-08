# Severity: rules, coverage and propagation (R76)

Status: ACTUAL CURRENT COVERAGE, proven by `tests/domain/enterprise/lane2/severityR76.test.ts` and `tests/domain/enterprise/lane2/riskRules.test.ts`. Hosted behaviour is UNVERIFIED.

## Why CRITICAL never occurred (root cause)

1. The rule catalogue (`policy/riskRules.ts`, mirrored by `grantAnalysis.deriveFindings`) assigns each rule one fixed severity; none was assigned CRITICAL. CRITICAL was never "downgraded" by a rule: no rule asked for it.
2. The stored-evidence vocabulary excluded it: `grantAnalysis.Severity`, `riskRules.RiskSeverity`, the campaign evidence descriptor schema enum and the reporting `Severity` were HIGH/MEDIUM/LOW/INFO. Only the exceptions ledger (`findingLedger.SEVERITIES`) and the remediation list ordering accepted CRITICAL.
3. One consumer actively coerced it: `systemGovernanceSteps.sevOf` mapped any value outside HIGH/MEDIUM/LOW/INFO to INFO, so a CRITICAL would have reached the exceptions ledger, escalation and the briefing as INFO. Fixed (CRITICAL passes through).
4. HIGH was NOT relabelled. Every pre-existing rule keeps its severity (asserted by test).

## Rule catalogue and severity (actual)

| Rule id | Severity | Evidence basis (stored permission-scheme grants) | Decision |
|---|---|---|---|
| OPEN_PROJECT_ADMINISTRATION (new, R76) | CRITICAL | `ADMINISTER_PROJECTS` held by holder type "anyone" or by an application role with no role key (any signed-in user). The grant itself is the evidence; it hands project configuration (roles, components, versions, details) to every such user. | Implemented. For the "Anyone" holder the effect for anonymous users also depends on the site setting "Allow anonymous access", which is not read (stated in the finding limitations). |
| PUBLIC_PROJECT_ACCESS | HIGH | Browse Projects to "anyone" | Unchanged. Not raised to CRITICAL: read access only, and the anonymous site setting is not read. |
| ANY_LOGGED_IN_BROWSE | MEDIUM | Browse Projects to every signed-in user | Unchanged. |
| DIRECT_USER_GRANTS | LOW | Browse/Administer granted to individual users | Unchanged. |
| GROUP_PROJECT_ADMINISTRATION | INFO | Administer Projects held by named groups | Unchanged. Group size and breadth are not collected, so "broad group" cannot be established from stored evidence: NOT rated higher. |
| TEAM_MANAGED_INDICATIVE | INFO | Team-managed project (indicative) | Unchanged. |

Existing installations that selected an explicit evaluation policy version keep evaluating the rules of that version until a new version is selected; the default policy includes the new rule (policy content hash changes accordingly). How those installations are told, preview the change and upgrade (and how a decline is remembered) is described in `POLICY_UPGRADE.md`.

## Not covered (no rule, by design until the evidence exists)

- Global permissions granted to all logged-in users or "anyone" (e.g. Administer Jira, Browse Users): global permissions are not collected; only administrator group membership by group NAME is read. No CRITICAL rule is justified without that evidence. GAP.
- Administer rights held by a broad named group: group membership size is not expanded (nested groups neither). GAP.
- Issue-level security, customer-portal access, organisation-level sharing, dynamic holders (assignee, reporter, lead, custom-field) and application roles with a key: not rated.
- Browse by "anyone" depends on the unread site-level anonymous-access setting.
- Grant-derived campaign items (PROJECT_PUBLIC_BROWSE, PROJECT_ANY_LOGGED_IN_BROWSE, SITE_ADMIN_GROUPS) carry an ordering hint, not a rule severity: `ITEM_TYPE_SEVERITY` gives them HIGH while the catalogue rates ANY_LOGGED_IN_BROWSE MEDIUM. Left unchanged (changing it would reorder existing lists); OWNER DECISION needed whether the hint should follow the catalogue.

## Propagation (each hop has a test)

classifier/rule (`riskRules`, `grantAnalysis`) -> descriptor (`evidenceDescriptor` schema enum, `FINDING_TYPES`) -> campaign item `evidenceSupport.severity` -> priority index shard -> list ordering (rank 4, first) -> exceptions observation (`sevOf`) -> ledger/escalation (`SEVERITIES`, `deriveEscalation`; escalation stays by authorised policy, never automatic from the label) -> briefing order (`reporting/pagination.SEVERITY_ORDER`) -> reporting views (labels, counts) -> health queue (P1) -> evidence pack observation (ATTENTION) -> gadget finding card (open, red). Consumers that set a default policy for CRITICAL (for example human attestation) read `findingLedger.SEVERITIES` / `isCriticalClass`.
