/**
 * Deterministic risk rules over a policy version (E05, E06; requirements F03, G13, G14).
 *
 * The rules are the existing finding catalogue of `src/resolvers/accessGrants.ts` `deriveFindings` (ids PUBLIC_PROJECT_ACCESS, ANY_LOGGED_IN_BROWSE,
 * GROUP_PROJECT_ADMINISTRATION, DIRECT_USER_GRANTS, TEAM_MANAGED_INDICATIVE), re-expressed as pure evaluators over the comparable subset so that a policy
 * VERSION decides which rules apply and their parameters, and Lane 1's `evaluateAgainstPolicy` produces the reproducible, hashed result:
 *   - a rule whose datasets are not COMPLETE (or whose evidence is legacy) is NOT_EVALUATED and its evaluator is NOT called: never PASS, never a finding;
 *   - severity is FIXED per rule (the existing catalogue's severities): no weights, no composite or AI score of any kind;
 *   - one finding per (rule, project): fingerprint = "<rule id>:<Jira project ID>" (D04, the same identity as findingLifecycle), never the project key;
 *   - every finding carries the affected resource (project ID and key label), the evidence reference (snapshot id and content hash), the evidence endpoints,
 *     limitation KEYS and a guidance text KEY (text in `RISK_TEXT`; a UI renders the key's text, it decides nothing);
 *   - projects whose permission data was not read are listed as NOT EVALUATED, never as "no finding".
 * Consistency with the shipped catalogue is pinned by a test that runs `deriveFindings` and these rules on the same data.
 */
import { contentHashOf, type JsonValue } from '../canonical';
import { createPolicyVersion, evaluateAgainstPolicy, type Assessment, type PolicyEvaluation, type PolicyVersion, type RuleEvaluator } from '../policyVersion';
import type { DatasetName, EvidenceRef } from '../evidenceRef';
import { findingIdentityOf } from '../projectIdentity';
import { validateComparableSubset, type CommittedEvidenceDescriptor, type ComparableSubset, type SubsetProject, type SubsetProjectAccess } from '../drift/comparableSubset';
import type { Validation } from '../canonical';

import { severityOrderIndex, type Severity } from '../severity';
export type RiskSeverity = Severity;
export const SEVERITY_RANK: Readonly<Record<RiskSeverity, number>> = Object.freeze({ CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3, INFO: 4 });
export const RISK_RULE_IDS = ['ANY_LOGGED_IN_BROWSE', 'DIRECT_USER_GRANTS', 'GROUP_PROJECT_ADMINISTRATION', 'OPEN_PROJECT_ADMINISTRATION', 'PUBLIC_PROJECT_ACCESS', 'TEAM_MANAGED_INDICATIVE'] as const;
export type RiskRuleId = typeof RISK_RULE_IDS[number];
export const RISK_RULE_VERSION = 1 as const;
/** Every grant-derived rule reads all four of these: an unreadable role makes a project unevaluable (`PROJECT_ROLE_MISSING`), so partial grants are never read as complete. */
export const RISK_REQUIRED_DATASETS: readonly DatasetName[] = Object.freeze(['projects', 'permissionSchemes', 'projectSchemeMapping', 'projectRoles'] as DatasetName[]);

export interface RiskHit { readonly project: SubsetProject; readonly detail: readonly string[] }
export interface RiskRuleDefinition {
  readonly ruleId: RiskRuleId;
  readonly severity: RiskSeverity;
  readonly indicative: boolean;
  readonly evidenceEndpoints: readonly string[];
  readonly limitationKeys: readonly string[];
  readonly guidanceKey: string;
  readonly titleKey: string;
  detect(subset: ComparableSubset, parameters: { readonly [k: string]: JsonValue }): RiskHit[];
}

const MAX_DETAIL = 20;
const byId = (s: ComparableSubset): Map<string, SubsetProject> => new Map(s.projects.map(p => [p.projectId, p]));
function hits(s: ComparableSubset, test: (a: SubsetProjectAccess, p: SubsetProject) => readonly string[] | null): RiskHit[] {
  const projects = byId(s);
  const out: RiskHit[] = [];
  for (const a of s.projectAccess) {
    const p = projects.get(a.projectId);
    if (!p) continue;
    const d = test(a, p);
    if (d) out.push({ project: p, detail: d.slice(0, MAX_DETAIL) });
  }
  return out.sort((x, y) => (x.project.projectId < y.project.projectId ? -1 : x.project.projectId > y.project.projectId ? 1 : 0));
}

export const RISK_RULES: Readonly<Record<RiskRuleId, RiskRuleDefinition>> = Object.freeze({
  PUBLIC_PROJECT_ACCESS: {
    ruleId: 'PUBLIC_PROJECT_ACCESS', severity: 'HIGH', indicative: false, evidenceEndpoints: ['GET /rest/api/3/permissionscheme?expand=all', 'GET /rest/api/3/project/{key}/permissionscheme'],
    limitationKeys: ['risk.limit.anonymous_site_setting_not_read'], guidanceKey: 'risk.public_project_access.guidance', titleKey: 'risk.public_project_access.title',
    detect: s => hits(s, a => (a.browse.anyone ? ['BROWSE_PROJECTS:anyone'] : null)),
  },
  ANY_LOGGED_IN_BROWSE: {
    ruleId: 'ANY_LOGGED_IN_BROWSE', severity: 'MEDIUM', indicative: false, evidenceEndpoints: ['GET /rest/api/3/permissionscheme?expand=all'],
    limitationKeys: ['risk.limit.customer_accounts_not_necessarily_covered'], guidanceKey: 'risk.any_logged_in_browse.guidance', titleKey: 'risk.any_logged_in_browse.title',
    detect: s => hits(s, a => (a.browse.anyLoggedIn ? ['BROWSE_PROJECTS:any_logged_in'] : null)),
  },
  OPEN_PROJECT_ADMINISTRATION: {
    ruleId: 'OPEN_PROJECT_ADMINISTRATION', severity: 'CRITICAL', indicative: false, evidenceEndpoints: ['GET /rest/api/3/permissionscheme?expand=all', 'GET /rest/api/3/project/{key}/permissionscheme'],
    limitationKeys: ['risk.limit.anonymous_site_setting_not_read', 'risk.limit.stored_grant_not_effective_access'], guidanceKey: 'risk.open_project_administration.guidance', titleKey: 'risk.open_project_administration.title',
    detect: s => hits(s, a => (a.administer.anyone || a.administer.anyLoggedIn ? [`ADMINISTER_PROJECTS:${a.administer.anyone ? 'anyone' : 'any_logged_in'}`] : null)),
  },
  GROUP_PROJECT_ADMINISTRATION: {
    ruleId: 'GROUP_PROJECT_ADMINISTRATION', severity: 'INFO', indicative: false, evidenceEndpoints: ['GET /rest/api/3/permissionscheme?expand=all', 'GET /rest/api/3/project/{key}/role/{id}'],
    limitationKeys: ['risk.limit.nested_groups_not_expanded'], guidanceKey: 'risk.group_project_administration.guidance', titleKey: 'risk.group_project_administration.title',
    detect: s => hits(s, a => (a.administer.groups.length > 0 ? a.administer.groups.map(g => `group:${g.name}:${g.via}`) : null)),
  },
  DIRECT_USER_GRANTS: {
    ruleId: 'DIRECT_USER_GRANTS', severity: 'LOW', indicative: false, evidenceEndpoints: ['GET /rest/api/3/permissionscheme?expand=all'],
    limitationKeys: ['risk.limit.users_counted_not_listed'], guidanceKey: 'risk.direct_user_grants.guidance', titleKey: 'risk.direct_user_grants.title',
    detect: (s, params) => {
      const min = typeof params.minDirectGrants === 'number' && Number.isInteger(params.minDirectGrants) && params.minDirectGrants >= 1 ? params.minDirectGrants : 1;
      return hits(s, a => (a.browse.directUserGrants + a.administer.directUserGrants >= min ? [`direct_user_grants:${a.browse.directUserGrants + a.administer.directUserGrants}`] : null));
    },
  },
  TEAM_MANAGED_INDICATIVE: {
    ruleId: 'TEAM_MANAGED_INDICATIVE', severity: 'INFO', indicative: true, evidenceEndpoints: ['GET /rest/api/3/project/{key}/permissionscheme'],
    limitationKeys: ['risk.limit.team_managed_not_documented'], guidanceKey: 'risk.team_managed_indicative.guidance', titleKey: 'risk.team_managed_indicative.title',
    detect: s => hits(s, (_a, p) => (p.style === 'next-gen' ? ['style:next-gen'] : null)),
  },
});

/** Text catalogue (English) for every key a finding can carry. A UI looks the key up; it never composes risk text itself. Adapted from the shipped catalogue wording. */
export const RISK_TEXT: Readonly<Record<string, string>> = Object.freeze({
  'risk.public_project_access.title': 'Project open to anonymous users',
  'risk.public_project_access.guidance': 'Jira settings > Issues > Permission schemes: open the scheme and review the Browse Projects grant; confirm the exposure is intended.',
  'risk.any_logged_in_browse.title': 'Project any signed-in user can browse',
  'risk.any_logged_in_browse.guidance': 'Jira settings > Issues > Permission schemes: confirm that every licensed user should see this project.',
  'risk.open_project_administration.title': 'Project permission scheme grants Administer Projects to everyone or to all signed-in users',
  'risk.open_project_administration.guidance': 'Jira settings > Issues > Permission schemes: open the scheme and review the Administer Projects grant; replace it with a specific group or project role.',
  'risk.group_project_administration.title': 'Groups with project administration rights',
  'risk.group_project_administration.guidance': 'Jira project settings > People, and Jira settings > User management > Groups: confirm each group is expected to administer this project.',
  'risk.direct_user_grants.title': 'Permissions granted to individual users',
  'risk.direct_user_grants.guidance': 'Jira settings > Issues > Permission schemes: replace individual grants with a group or role where possible.',
  'risk.team_managed_indicative.title': 'Team-managed project: indicative only',
  'risk.team_managed_indicative.guidance': 'Open the project: Project settings > Access, and confirm its access level.',
  'risk.limit.stored_grant_not_effective_access': 'This is a stored permission-scheme grant. It is not an effective-access result: which individual users hold it, their product access, and whether it has been used are not established. Administer Projects is project-scoped and does not include Administer Jira.',
  'risk.limit.anonymous_site_setting_not_read': 'Anonymous access also depends on the site-level "Allow anonymous access" setting, which is not read here.',
  'risk.limit.customer_accounts_not_necessarily_covered': 'Customer and portal accounts are not necessarily covered by this grant.',
  'risk.limit.nested_groups_not_expanded': 'Nested groups are not expanded.',
  'risk.limit.users_counted_not_listed': 'Individual users are counted, not listed, to avoid storing account identifiers.',
  'risk.limit.team_managed_not_documented': 'Atlassian does not document permission-scheme data for team-managed projects.',
});

/** Every key referenced by any rule has text (a test pins this). */
export const allGuidanceKeys = (): string[] => [...new Set(RISK_RULE_IDS.flatMap(id => [RISK_RULES[id].guidanceKey, RISK_RULES[id].titleKey, ...RISK_RULES[id].limitationKeys]))].sort();

// ---- policy and evaluators -----------------------------------------------------------------------------------------------------------------------

/** The default risk policy: version 1 (or N+1 of `previous`) holding every rule at its current version. */
export function createRiskPolicy(i: { policyId: string; createdAtUtc: string; parameters?: { DIRECT_USER_GRANTS?: { minDirectGrants: number } } }, previous: PolicyVersion | null): Validation<PolicyVersion> {
  return createPolicyVersion({
    policyId: i.policyId, createdAtUtc: i.createdAtUtc,
    rules: RISK_RULE_IDS.map(id => ({ ruleId: id, ruleVersion: RISK_RULE_VERSION, parameters: id === 'DIRECT_USER_GRANTS' ? { minDirectGrants: i.parameters?.DIRECT_USER_GRANTS?.minDirectGrants ?? 1 } : {} })),
  }, previous);
}

/** The facts container of an assessment: the comparable subset, nothing else. */
export const factsOf = (subset: ComparableSubset): { [k: string]: JsonValue } => ({ subset: JSON.parse(JSON.stringify(subset)) as JsonValue });
/** Assessment of a committed descriptor: its evidence reference and its comparable subset. */
export const assessmentOf = (d: CommittedEvidenceDescriptor): Assessment => ({ evidence: d.ref, facts: factsOf(d.subset) });

function subsetOf(a: Assessment): ComparableSubset | null {
  const v = validateComparableSubset((a.facts as { subset?: unknown }).subset);
  return v.ok ? v.value : null;
}

/** One evaluator per rule. FAIL when the rule has at least one hit; the reason is a count code. An invalid facts container is NOT_EVALUATED (fail closed). */
export function buildRiskEvaluators(): { [idAtVersion: string]: RuleEvaluator } {
  const out: { [k: string]: RuleEvaluator } = {};
  for (const id of RISK_RULE_IDS) {
    const def = RISK_RULES[id];
    out[`${id}@${RISK_RULE_VERSION}`] = {
      ruleId: id, ruleVersion: RISK_RULE_VERSION, requiresDatasets: RISK_REQUIRED_DATASETS,
      evaluate: (a, params) => {
        const s = subsetOf(a);
        if (!s) return { outcome: 'NOT_EVALUATED', reason: 'FACTS_INVALID' };
        const n = def.detect(s, params).length;
        return n > 0 ? { outcome: 'FAIL', reason: `HITS:${n}` } : { outcome: 'PASS', reason: null };
      },
    };
  }
  return out;
}

// ---- assessment ----------------------------------------------------------------------------------------------------------------------------------

export interface RiskEvidenceRef { readonly snapshotId: string; readonly contentHash: string; readonly hashKind: EvidenceRef['hashKind']; readonly collectionContext: EvidenceRef['collectionContext']; readonly collectedAtUtc: string }
export interface RiskFinding {
  /** "<rule id>:<Jira project ID>" (D04). Stable across runs and renames. */
  readonly fingerprint: string;
  readonly ruleId: RiskRuleId;
  readonly ruleVersion: number;
  readonly severity: RiskSeverity;
  readonly indicative: boolean;
  readonly projectId: string;
  readonly keyLabel: string | null;
  readonly detail: readonly string[];
  readonly evidence: RiskEvidenceRef;
  readonly evidenceEndpoints: readonly string[];
  readonly limitationKeys: readonly string[];
  readonly guidanceKey: string;
  readonly titleKey: string;
}
export interface RiskAssessment {
  readonly evaluation: PolicyEvaluation;
  readonly findings: readonly RiskFinding[];
  /** Rules that were NOT evaluated, with the reason (dataset not complete, legacy, no evaluator, invalid facts). Absent findings for these say nothing. */
  readonly notEvaluated: ReadonlyArray<{ readonly ruleId: string; readonly reason: string }>;
  /** Projects listed in the run whose permission data was not read: never reported as "no finding". */
  readonly projectsNotEvaluated: readonly string[];
  readonly evaluatedProjectIds: readonly string[];
}

const refOf = (e: EvidenceRef): RiskEvidenceRef => ({ snapshotId: e.snapshotId, contentHash: e.contentHash, hashKind: e.hashKind, collectionContext: e.collectionContext, collectedAtUtc: e.collectedAtUtc });

/** Evaluate a policy version against an assessment and derive the findings of every FAILED rule. Deterministic: sorted, no clock, no randomness. */
export function assessRisks(policy: PolicyVersion, assessment: Assessment): RiskAssessment {
  const evaluators = buildRiskEvaluators();
  const evaluation = evaluateAgainstPolicy(policy, assessment, evaluators);
  const subset = subsetOf(assessment);
  const findings: RiskFinding[] = [];
  const notEvaluated: Array<{ ruleId: string; reason: string }> = [];
  const evidence = refOf(assessment.evidence);
  for (const r of evaluation.results) {
    if (r.outcome === 'NOT_EVALUATED') { notEvaluated.push({ ruleId: r.ruleId, reason: r.reason ?? 'UNSPECIFIED' }); continue; }
    if (r.outcome !== 'FAIL' || !subset) continue;
    const def = RISK_RULES[r.ruleId as RiskRuleId];
    if (!def || r.ruleVersion !== RISK_RULE_VERSION) continue;
    const params = policy.rules.find(x => x.ruleId === r.ruleId)?.parameters ?? {};
    for (const h of def.detect(subset, params)) {
      findings.push({
        fingerprint: findingIdentityOf(def.ruleId, h.project.projectId), ruleId: def.ruleId, ruleVersion: RISK_RULE_VERSION, severity: def.severity, indicative: def.indicative,
        projectId: h.project.projectId, keyLabel: h.project.keyLabel, detail: h.detail, evidence, evidenceEndpoints: def.evidenceEndpoints, limitationKeys: def.limitationKeys, guidanceKey: def.guidanceKey, titleKey: def.titleKey,
      });
    }
  }
  const evaluated = new Set((subset?.projectAccess ?? []).map(a => a.projectId));
  const sortId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    evaluation, findings: findings.sort((a, b) => sortId(a.fingerprint, b.fingerprint)), notEvaluated: notEvaluated.sort((a, b) => sortId(a.ruleId, b.ruleId)),
    projectsNotEvaluated: (subset?.projects ?? []).map(p => p.projectId).filter(id => !evaluated.has(id)).sort(sortId), evaluatedProjectIds: [...evaluated].sort(sortId),
  };
}

/** Priority order (G13): severity, then the caller's first-seen time (older first, when supplied), then fingerprint. A pure ordering, NOT a score. */
export function prioritise(findings: readonly RiskFinding[], firstSeenAtUtc?: ReadonlyMap<string, string>): RiskFinding[] {
  return [...findings].sort((a, b) => {
    const s = severityOrderIndex(a.severity) - severityOrderIndex(b.severity);
    if (s !== 0) return s;
    const fa = firstSeenAtUtc?.get(a.fingerprint), fb = firstSeenAtUtc?.get(b.fingerprint);
    if (fa !== undefined && fb !== undefined && fa !== fb) return fa < fb ? -1 : 1;
    return a.fingerprint < b.fingerprint ? -1 : a.fingerprint > b.fingerprint ? 1 : 0;
  });
}

// ---- persistent risk lifecycle input (for Lane 3B) -----------------------------------------------------------------------------------------------

export const LIFECYCLE_INPUT_SCHEMA = 1 as const;
export const MAX_LIFECYCLE_PROJECT_IDS = 20_000;
/**
 * What Lane 3B's lifecycle needs to decide NEW / STILL_PRESENT / RESOLVED_VERIFIED / NOT_VISIBLE / VERIFICATION_FAILED / COVERAGE_INCOMPLETE (the semantics of
 * findingLifecycle.ts): the present fingerprints, which rules were really evaluated, and which project IDs were really evaluated. A finding is RESOLVED_VERIFIED
 * only if its rule was evaluated, its project ID is in `evaluatedProjectIds`, and its fingerprint is absent. This module decides none of that: it supplies facts.
 */
export interface RiskLifecycleInput {
  readonly schemaVersion: typeof LIFECYCLE_INPUT_SCHEMA;
  readonly evidence: RiskEvidenceRef;
  readonly policy: { readonly policyId: string; readonly version: number; readonly policyHash: string; readonly evaluationHash: string; readonly assessmentHash: string };
  readonly ruleStatuses: ReadonlyArray<{ readonly ruleId: string; readonly ruleVersion: number; readonly outcome: 'PASS' | 'FAIL' | 'NOT_EVALUATED'; readonly reason: string | null }>;
  readonly present: ReadonlyArray<{ readonly fingerprint: string; readonly ruleId: string; readonly projectId: string; readonly severity: RiskSeverity }>;
  readonly evaluatedProjectIds: readonly string[];
  readonly evaluatedProjectIdsTruncated: boolean;
  readonly projectsNotEvaluated: readonly string[];
  readonly inputHash: string;
}

export function buildRiskLifecycleInput(a: RiskAssessment, assessment: Assessment): RiskLifecycleInput {
  const truncated = a.evaluatedProjectIds.length > MAX_LIFECYCLE_PROJECT_IDS;
  const body = {
    schemaVersion: LIFECYCLE_INPUT_SCHEMA, evidence: refOf(assessment.evidence),
    policy: { policyId: a.evaluation.policyId, version: a.evaluation.policyVersion, policyHash: a.evaluation.policyHash, evaluationHash: a.evaluation.evaluationHash, assessmentHash: a.evaluation.assessmentHash },
    ruleStatuses: a.evaluation.results.map(r => ({ ruleId: r.ruleId, ruleVersion: r.ruleVersion, outcome: r.outcome, reason: r.reason })),
    present: a.findings.map(f => ({ fingerprint: f.fingerprint, ruleId: f.ruleId, projectId: f.projectId, severity: f.severity })),
    // When truncated, no absence may be concluded from the list: `evaluatedProjectIdsTruncated` tells Lane 3B so.
    evaluatedProjectIds: truncated ? [] : [...a.evaluatedProjectIds], evaluatedProjectIdsTruncated: truncated, projectsNotEvaluated: a.projectsNotEvaluated.slice(0, MAX_LIFECYCLE_PROJECT_IDS),
  };
  return Object.freeze({ ...body, inputHash: contentHashOf(body) }) as RiskLifecycleInput;
}
