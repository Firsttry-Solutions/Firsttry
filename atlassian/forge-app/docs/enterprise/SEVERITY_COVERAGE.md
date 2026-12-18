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
- Grant-derived campaign items (PROJECT_PUBLIC_BROWSE, PROJECT_ANY_LOGGED_IN_BROWSE, SITE_ADMIN_GROUPS): R76c aligned the ordering hint `ITEM_TYPE_SEVERITY` with the catalogue (ANY_LOGGED_IN_BROWSE MEDIUM, see below). Items created earlier keep the severity they were assessed with.

## Propagation (each hop has a test)

classifier/rule (`riskRules`, `grantAnalysis`) -> descriptor (`evidenceDescriptor` schema enum, `FINDING_TYPES`) -> campaign item `evidenceSupport.severity` -> priority index shard -> list ordering (rank 4, first) -> exceptions observation (`sevOf`) -> ledger/escalation (`SEVERITIES`, `deriveEscalation`; escalation stays by authorised policy, never automatic from the label) -> briefing order (`reporting/pagination.SEVERITY_ORDER`) -> reporting views (labels, counts) -> health queue (P1) -> evidence pack observation (ATTENTION) -> gadget finding card (open, red). Consumers that set a default policy for CRITICAL (for example human attestation) read `findingLedger.SEVERITIES` / `isCriticalClass`.


## R76c: ANY_LOGGED_IN_BROWSE is MEDIUM (justification)

Documented Jira semantics (Atlassian, fetched 2026-12-08):
- Permission-scheme holder types: `anyone` = "Grant for anonymous users"; `applicationRole` = "Grant for users with access to the specified application" (https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-permission-schemes/).
- "Granting the Browse permission to Public means work items ... are publicly viewable on the internet" (https://support.atlassian.com/jira-cloud-administration/docs/manage-project-permissions/). Anonymous exposure is therefore a different class from an application-role grant.
- Browse Projects is a read permission; a holder of the application role has been invited to the site and (for most products) occupies a licensed seat (https://support.atlassian.com/jira-cloud-administration/docs/troubleshoot-permissions-configurations/).
What FirstTry observes: the stored scheme grant (holder type `applicationRole` with no role key) on BROWSE_PROJECTS. Not observed: effective access of any user, product-access membership, licensing, customer/portal accounts, actual use.
Conclusion: read-only exposure to authenticated, site-invited users is MEDIUM (the catalogue value, unchanged); it is below PUBLIC_PROJECT_ACCESS (HIGH, internet exposure). The legacy HIGH ordering hint was an over-classification relative to the catalogue and is corrected for NEW items only.

Separation of severity and remediation priority: severity is the assessed classification; list order is (severity rank, exposure rank, finding id, review item id). Exposure (`ITEM_EXPOSURE`) is the existing, separate priority tiebreaker, so no new field and no cursor change was needed: the keyset cursor (rank numbers CRITICAL 4 .. INFO 0) stays valid; an unknown severity ranks as MEDIUM (2).
Historical classification: new grant-derived items store `assessedSeverity` (optional payload field, outside the creation fingerprint and the item-set hash, so in-flight campaigns still resolve). Items without it use the FROZEN `LEGACY_ITEM_TYPE_SEVERITY` (ANY_LOGGED_IN = HIGH), and existing shards hold the value they were built with, so stored items and shards are unchanged. Forward-only: code older than R76c would reject an item carrying the new optional field.
Existing list tests: none asserted the HIGH hint. One assertion depended on the order: tests/runtime/remediationReach.test.ts (R74 list mode) asserted the serialised admin list never contains "contractors|K10001"; with ANY_LOGGED_IN now MEDIUM the linked finding falls inside the 2-item deep-discovery budget, so the admin viewer's own Jira task text (`task`, `display`) appears. The assertion now excludes those two viewer-read fields (the server-built fields are still checked). Reviewed as obsolete-by-ordering, not a leak: the viewer reads the task as themselves. FORWARD-ONLY CAVEAT: `assessedSeverity` is an optional item field added in R76c; code older than R76c cannot read items that carry it (accepted by the owner).

## R76c: severity integrity (one module, no silent coercion)

Single source of truth: `src/domain/enterprise/severity.ts` (SEVERITIES, parse, classify, require, rank, compare, max). Unknown or malformed severity (anything not exactly one of the five strings; own-property check, so "constructor"/"__proto__" are unknown):
- write boundaries REJECT with the bounded error `SEVERITY_INVALID` (exceptions observation step `sevOf`, ledger `validateObservation` -> INVALID, descriptor schema enum, item payload schema enum, shard parse -> fall back to item records);
- read paths keep the row as the explicit marker `UNKNOWN_SEVERITY`, order it as MEDIUM (above LOW/INFO so never buried, below HIGH/CRITICAL so no unassessed escalation claim), flag it (remediation list `coverage.unknownSeverity` and `complete=false`; legacy reporting reader marks the finding list incomplete; health queue P2 data-quality entry; evidence pack observation ATTENTION), and never auto-resolve or lower an existing severity.

Coercions and fallbacks found, with disposition:
| Location | Before | Now |
|---|---|---|
| systemGovernanceSteps `sevOf` | unknown -> INFO | rejected (SEVERITY_INVALID) |
| remediationDiscovery `SEVERITY_RANK[..] ?? 0` | unknown = INFO rank, INFO absent | shared rank, unknown = MEDIUM, flagged |
| priorityIndex `priorityEntryOf` | any string passed through; non-string -> hint/MEDIUM | validated; invalid -> UNKNOWN_SEVERITY; hint-less item types keep the legacy MEDIUM ordering default (not an assessment) |
| priorityIndex `parseShard` | any string accepted | five values or the marker, else null (fallback) |
| reportingReaders legacy findings | unknown row silently dropped | list flagged incomplete (counts are lower bounds) |
| reporting `RISK_SPEC` / briefing `SEVERITY_ORDER.indexOf` | unknown = -1 (sorted FIRST) | ordered as MEDIUM |
| viewModels top-risk rows | unknown row dropped | shown as "Unknown severity" |
| dashboardService `by[f.severity]++` | NaN bucket | bucketed as MEDIUM (unreachable after the reader fix) |
| findingLedger `f.severity in SEVERITY_ORDER` | accepted "constructor", "toString" | own-property check |
| findingLedger notification rank, exceptionsView sort | unguarded lookup | shared order index |
| health `findingsBySeverity` loop | unknown keys ignored | P2 data-quality entry |
| evidencePack observation | not CRITICAL/HIGH/MEDIUM -> INFO | LOW/INFO -> INFO; unknown -> ATTENTION |
Unchanged by design: `!== 'INFO'` filters (an unknown severity passes them, i.e. is shown), gadget evidence card (unknown shown amber, not hidden), duplicated type aliases now re-export the shared type. Separate vocabularies, not part of the finding enum and not coerced: drift engine (`DriftSeverity` incl. NONE), access-review SLA levels, revert-generator WARNING.
Propagation proof: `tests/domain/enterprise/lane2/severityIntegrityR76c.test.ts` enumerates all five through rules, descriptor, index entry and shard, ledger and view, reporting pages, health, evidence pack and the remediation list.

## R76c: OPEN_PROJECT_ADMINISTRATION (CRITICAL): what is and is not established

Established: a permission scheme assigned to the project contains an ADMINISTER_PROJECTS grant whose holder is `anyone` (anonymous) or an `applicationRole` without a role key. Administer Projects is project-scoped delegated administration (project roles, components, versions, details); it is not Administer Jira.
NOT established: effective access of any user (group membership, product access, licences, dynamic holders, issue security), whether anonymous access is enabled on the site (setting not read), whether the permission was ever used (no audit/misuse data), nested effects of other schemes. The finding text now says "stored grant, not an effective-access result" and no longer says "any user can administer". CRITICAL is retained: an open delegated-administration grant is a configuration-integrity exposure independent of observed misuse; the severity is for the grant, not a claim of compromise. No unrelated rule was relabelled.
Global permissions and group membership remain coverage gaps: see ROADMAP_COVERAGE_GAPS.md.
