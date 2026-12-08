/**
 * Lane 2 / (8) deterministic policy evaluation over policy versions: risk rules for the existing finding types, severity, affected resources, evidence refs,
 * limitations and guidance text keys, persistent risk lifecycle input for Lane 3B. No AI, no composite score.
 */
import { describe, it, expect } from 'vitest';
import {
  RISK_RULES, RISK_RULE_IDS, RISK_RULE_VERSION, RISK_REQUIRED_DATASETS, RISK_TEXT, allGuidanceKeys, createRiskPolicy, assessRisks, assessmentOf, buildRiskEvaluators, factsOf, prioritise,
  buildRiskLifecycleInput, MAX_LIFECYCLE_PROJECT_IDS, SEVERITY_RANK, type RiskFinding,
} from '../../../../src/domain/enterprise/policy/riskRules';
import { buildComparableSubset, buildDescriptor, comparableSubsetHash, type CommittedEvidenceDescriptor, type ComparableSubset } from '../../../../src/domain/enterprise/drift/comparableSubset';
import { evaluateAgainstPolicy, verifyEvaluationReproducible, validatePolicyVersion, createPolicyVersion, type RuleEvaluator } from '../../../../src/domain/enterprise/policyVersion';
import { buildProjectAccess, deriveFindings } from '../../../../src/resolvers/accessGrants';
import { classifyFindings, findingIdentityOf } from '../../../../src/resolvers/findingLifecycle';
import { COVERAGE_DATASETS, overallState } from '../../../../src/resolvers/coverage';
import { sha256Hex } from '../../../../src/domain/enterprise/canonical';

const T0 = '2026-12-06T10:00:00.000Z';
const ALL = Object.fromEntries(COVERAGE_DATASETS.map(d => [d, { state: 'COMPLETE', freshness: 'FRESH', readAtUtc: T0 }])) as any;

interface ProjIn { id: string; key: string; style?: string; grants?: any[] }
const grant = (permission: string, holder: any) => ({ permission, holder });
const SCHEMES: Record<string, any[]> = {
  open: [grant('BROWSE_PROJECTS', { type: 'anyone' })],
  loggedIn: [grant('BROWSE_PROJECTS', { type: 'applicationRole' })],
  groupAdmin: [grant('ADMINISTER_PROJECTS', { type: 'group', group: { name: 'platform-admins' } })],
  roleAdmin: [grant('ADMINISTER_PROJECTS', { type: 'projectRole', parameter: '10002' })],
  direct: [grant('BROWSE_PROJECTS', { type: 'user' }), grant('ADMINISTER_PROJECTS', { type: 'user' })],
  everything: [grant('BROWSE_PROJECTS', { type: 'anyone' }), grant('BROWSE_PROJECTS', { type: 'applicationRole' }), grant('BROWSE_PROJECTS', { type: 'user' }), grant('ADMINISTER_PROJECTS', { type: 'group', group: { name: 'x-admins' } })],
  closed: [grant('BROWSE_PROJECTS', { type: 'projectRole', parameter: '10003' })],
};
const ROLES = new Map<string, { name: string; groups: string[]; userCount: number }>([['10002', { name: 'Administrators', groups: ['role-admins'], userCount: 2 }], ['10003', { name: 'Developers', groups: ['devs'], userCount: 4 }]]);
const PROJECTS: Array<ProjIn & { scheme: string }> = [
  { id: '100', key: 'PUB', scheme: 'open' }, { id: '101', key: 'LOG', scheme: 'loggedIn' }, { id: '102', key: 'GRP', scheme: 'groupAdmin' }, { id: '103', key: 'ROLE', scheme: 'roleAdmin' },
  { id: '104', key: 'DIR', scheme: 'direct' }, { id: '105', key: 'ALL', scheme: 'everything' }, { id: '106', key: 'TM', scheme: 'closed', style: 'next-gen' }, { id: '107', key: 'OK', scheme: 'closed' },
];

function collect() {
  const access = PROJECTS.map(p => buildProjectAccess({ key: p.key, name: `Project ${p.key}`, style: p.style ?? 'classic' }, { id: '1', name: p.scheme, permissions: SCHEMES[p.scheme] }, ROLES));
  const { findings } = deriveFindings(access);
  return { access, legacyFindings: findings };
}
function toSubset(access: ReturnType<typeof collect>['access'], over: { skipAccess?: string[]; projects?: ProjIn[] } = {}): ComparableSubset {
  const byKey = new Map(PROJECTS.map(p => [p.key, p]));
  const r = buildComparableSubset({
    inventory: (over.projects ?? PROJECTS).map(p => ({ id: p.id, key: p.key, name: `Project ${p.key}`, style: p.style ?? 'classic' })),
    access: access.filter(a => !(over.skipAccess ?? []).includes(a.key)).map(a => ({ projectId: (byKey.get(a.key) as ProjIn).id, browse: a.browse as any, administer: a.administer as any })),
    adminGroups: ['jira-administrators'], totals: { accounts: 50, globalAdmins: 2, accountsByType: { atlassian: 50 } },
  });
  if (!r.ok) throw new Error((r.errors ?? []).join());
  return r.value;
}
function descriptor(sub: ComparableSubset, over: { datasets?: any; legacy?: boolean; context?: 'ADMIN_INITIATED' | 'SCHEDULED_APP'; id?: string } = {}): CommittedEvidenceDescriptor {
  const datasets = over.datasets ?? ALL;
  const states = Object.fromEntries(COVERAGE_DATASETS.map(d => [d, datasets[d].state]));
  const rank = ['COMPLETE', 'PARTIAL', 'UNKNOWN', 'FAILED'];
  const overall = COVERAGE_DATASETS.map(d => states[d]).reduce((w: string, s: string) => (rank.indexOf(s) > rank.indexOf(w) ? s : w), 'COMPLETE');
  const r = buildDescriptor({
    ref: { snapshotId: over.id ?? 'snap-risk-1', contentHash: comparableSubsetHash(sub), hashKind: 'CONTENT_HASH', evidenceSchemaVersion: 'ecl.snapshot@2', collectionContext: over.context ?? 'ADMIN_INITIATED', collectedAtUtc: T0,
      coverage: { legacy: over.legacy === true, overall, datasets: states, projectsBasis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID', historyTruncated: false, projectIdentityPresent: true } } as any,
    datasets, subset: sub,
  });
  if (!r.ok) throw new Error((r.errors ?? []).join());
  return r.value;
}
const policyV1 = () => { const r = createRiskPolicy({ policyId: 'risk-default', createdAtUtc: T0 }, null); if (!r.ok) throw new Error((r.errors ?? []).join()); return r.value; };

describe('rule catalogue is the existing finding catalogue', () => {
  it('the rule ids and severities are exactly those of accessGrants deriveFindings', () => {
    expect([...RISK_RULE_IDS].sort()).toEqual(['ANY_LOGGED_IN_BROWSE', 'DIRECT_USER_GRANTS', 'GROUP_PROJECT_ADMINISTRATION', 'OPEN_PROJECT_ADMINISTRATION', 'PUBLIC_PROJECT_ACCESS', 'TEAM_MANAGED_INDICATIVE']);
    const { legacyFindings } = collect();
    for (const f of legacyFindings) { expect(RISK_RULES[f.id as keyof typeof RISK_RULES], f.id).toBeDefined(); expect(RISK_RULES[f.id as keyof typeof RISK_RULES].severity).toBe(f.severity); }
    expect(legacyFindings.map(f => f.id).sort()).toEqual([...RISK_RULE_IDS].filter(i => i !== 'OPEN_PROJECT_ADMINISTRATION'));   // R76 rule: absent here because no fixture scheme grants Administer Projects to everyone (tests/.../severityR76.test.ts)
    expect(Object.fromEntries(RISK_RULE_IDS.map(i => [i, RISK_RULES[i].severity]))).toEqual({ OPEN_PROJECT_ADMINISTRATION: 'CRITICAL', PUBLIC_PROJECT_ACCESS: 'HIGH', ANY_LOGGED_IN_BROWSE: 'MEDIUM', DIRECT_USER_GRANTS: 'LOW', GROUP_PROJECT_ADMINISTRATION: 'INFO', TEAM_MANAGED_INDICATIVE: 'INFO' });
    expect(RISK_RULES.TEAM_MANAGED_INDICATIVE.indicative).toBe(true);
  });
  it('CONSISTENCY: on the same data the rules and the shipped deriveFindings affect exactly the same projects, for every rule', async () => {
    const { access, legacyFindings } = collect();
    const a = assessRisks(policyV1(), assessmentOf(descriptor(toSubset(access))));
    expect(a.notEvaluated).toEqual([]);
    for (const f of legacyFindings) {
      const expectedIds = new Set(f.appliesTo.map(k => (PROJECTS.find(p => p.key === k) as ProjIn).id));
      const got = new Set(a.findings.filter(x => x.ruleId === f.id).map(x => x.projectId));
      expect(got, f.id).toEqual(expectedIds);
    }
    const total = legacyFindings.reduce((n, f) => n + f.appliesTo.length, 0);
    expect(a.findings.length).toBe(total);
  });
  it('every rule reads all four grant datasets; every key a finding can carry has text; a UI looks the key up and decides nothing', () => {
    expect([...RISK_REQUIRED_DATASETS].sort()).toEqual(['permissionSchemes', 'projectRoles', 'projectSchemeMapping', 'projects']);
    for (const k of allGuidanceKeys()) expect(RISK_TEXT[k], k).toBeTruthy();
    for (const e of Object.values(buildRiskEvaluators())) expect([...e.requiresDatasets]).toEqual([...RISK_REQUIRED_DATASETS]);
    for (const id of RISK_RULE_IDS) { expect(RISK_RULES[id].evidenceEndpoints.length).toBeGreaterThan(0); expect(RISK_RULES[id].limitationKeys.length).toBeGreaterThan(0); }
  });
});

describe('policy versions: reproducible, hashed, immutable', () => {
  it('version 1 holds every rule; a parameter change is version 2 linked to the hash of version 1; v1 is untouched', () => {
    const v1 = policyV1();
    expect(v1.version).toBe(1);
    expect(v1.rules.map(r => r.ruleId)).toEqual([...RISK_RULE_IDS]);
    expect(v1.rules.every(r => r.ruleVersion === RISK_RULE_VERSION)).toBe(true);
    const v2r = createRiskPolicy({ policyId: 'risk-default', createdAtUtc: '2026-12-07T10:00:00.000Z', parameters: { DIRECT_USER_GRANTS: { minDirectGrants: 3 } } }, v1);
    expect(v2r.ok).toBe(true);
    const v2 = v2r.value as any;
    expect(v2).toMatchObject({ version: 2, previous: { version: 1, contentHash: v1.contentHash } });
    expect(v2.contentHash).not.toBe(v1.contentHash);
    expect(validatePolicyVersion(v1).ok).toBe(true);
    expect(createRiskPolicy({ policyId: 'risk-default', createdAtUtc: '2026-12-07T10:00:00.000Z' }, v1).errors).toContain('NO_CHANGE');
    expect(createRiskPolicy({ policyId: 'other', createdAtUtc: '2026-12-07T10:00:00.000Z' }, v1).errors).toContain('POLICY_ID_MISMATCH');
  });
  it('the evaluation is reproducible from (policy hash, assessment hash); a result under v1 is never attributed to v2', () => {
    const { access } = collect();
    const assessment = assessmentOf(descriptor(toSubset(access)));
    const v1 = policyV1();
    const ev = evaluateAgainstPolicy(v1, assessment, buildRiskEvaluators());
    expect(ev.results.map(r => r.outcome)).toEqual(['FAIL', 'FAIL', 'FAIL', 'PASS', 'FAIL', 'FAIL']);   // R76: OPEN_PROJECT_ADMINISTRATION (4th by id) PASSES here: no fixture scheme grants Administer Projects to everyone
    expect(verifyEvaluationReproducible(ev, v1, assessment, buildRiskEvaluators())).toEqual({ reproducible: true, reasons: [] });
    const v2 = createRiskPolicy({ policyId: 'risk-default', createdAtUtc: '2026-12-07T10:00:00.000Z', parameters: { DIRECT_USER_GRANTS: { minDirectGrants: 3 } } }, v1).value as any;
    expect(verifyEvaluationReproducible(ev, v2, assessment, buildRiskEvaluators())).toEqual({ reproducible: false, reasons: ['POLICY_MISMATCH'] });
    const e2 = evaluateAgainstPolicy(v2, assessment, buildRiskEvaluators());
    expect(e2.policyHash).not.toBe(ev.policyHash);
    expect(e2.results.find(r => r.ruleId === 'DIRECT_USER_GRANTS')?.outcome).toBe('PASS');            // the parameter really changed the outcome
    expect(JSON.stringify(ev)).toBe(JSON.stringify(evaluateAgainstPolicy(v1, assessment, buildRiskEvaluators())));       // deterministic: no clock, no randomness
  });
});

describe('NOT_EVALUATED, never PASS and never a finding, when evidence is not complete and fresh', () => {
  it('each required dataset in a non-COMPLETE state (or not FRESH) leaves EVERY rule NOT_EVALUATED, with the evaluator not called', () => {
    const { access } = collect();
    const sub = toSubset(access);
    let called = 0;
    const spy: { [k: string]: RuleEvaluator } = Object.fromEntries(Object.entries(buildRiskEvaluators()).map(([k, e]) => [k, { ...e, evaluate: (a: any, p: any) => { called++; return e.evaluate(a, p); } }]));
    for (const d of RISK_REQUIRED_DATASETS) for (const [state, freshness] of [['PARTIAL', 'FRESH'], ['UNKNOWN', 'FRESH'], ['FAILED', 'FRESH'], ['COMPLETE', 'CARRIED_FORWARD'], ['COMPLETE', 'STALE']] as const) {
      const ds = { ...ALL, [d]: { state, freshness, readAtUtc: T0 } };
      // the reference is built the way Lane 2's planner builds it: a COMPLETE-but-not-FRESH dataset is UNKNOWN for Lane 1
      const eff = { ...ds, [d]: { ...ds[d], state: state === 'COMPLETE' && freshness !== 'FRESH' ? 'UNKNOWN' : state } };
      const desc = descriptor(sub, { datasets: ds });
      const refForLane1 = { ...desc, ref: { ...desc.ref, coverage: { ...desc.ref.coverage, datasets: Object.fromEntries(COVERAGE_DATASETS.map(k => [k, eff[k].state])), overall: overallState(Object.fromEntries(COVERAGE_DATASETS.map(k => [k, { state: eff[k].state }]))) } } };
      const ev = evaluateAgainstPolicy(policyV1(), { evidence: refForLane1.ref as any, facts: factsOf(sub) }, spy);
      expect(ev.results.every(r => r.outcome === 'NOT_EVALUATED'), `${d} ${state}/${freshness}`).toBe(true);
      expect(ev.results.every(r => (r.reason ?? '').startsWith('DATASET_NOT_COMPLETE:')), `${d}`).toBe(true);
    }
    expect(called).toBe(0);
    const a = assessRisks(policyV1(), assessmentOf(descriptor(sub, { datasets: { ...ALL, projectRoles: { state: 'PARTIAL', freshness: 'FRESH', readAtUtc: T0 } } })));
    expect(a.findings).toEqual([]);                                                                       // not "no findings": findings are withheld and the rules say why
    expect(a.notEvaluated.length).toBe(RISK_RULE_IDS.length);   // R76: was 5; the rule catalogue now has 6 rules
    expect(a.notEvaluated.every(n => n.reason === 'DATASET_NOT_COMPLETE:projectRoles')).toBe(true);
  });
  it('a scheduled-context run (projects UNKNOWN on the app listing, grants not read) evaluates nothing; legacy evidence evaluates nothing', () => {
    const { access } = collect();
    const sub = toSubset(access);
    const sched = { ...ALL, projects: { state: 'UNKNOWN', freshness: 'FRESH', readAtUtc: T0 }, permissionSchemes: { state: 'UNKNOWN', freshness: 'UNAVAILABLE', readAtUtc: null }, projectSchemeMapping: { state: 'UNKNOWN', freshness: 'UNAVAILABLE', readAtUtc: null }, projectRoles: { state: 'UNKNOWN', freshness: 'UNAVAILABLE', readAtUtc: null } };
    const a = assessRisks(policyV1(), assessmentOf(descriptor(sub, { datasets: sched, context: 'SCHEDULED_APP' })));
    expect(a.findings).toEqual([]);
    expect(a.notEvaluated.length).toBe(RISK_RULE_IDS.length);   // R76: was 5; the rule catalogue now has 6 rules
    const legacy = assessRisks(policyV1(), assessmentOf(descriptor(sub, { legacy: true, datasets: Object.fromEntries(COVERAGE_DATASETS.map(d => [d, { state: 'UNKNOWN', freshness: 'FRESH', readAtUtc: null }])) })));
    expect(legacy.findings).toEqual([]);
    expect(legacy.notEvaluated.every(n => n.reason === 'LEGACY_EVIDENCE')).toBe(true);
  });
  it('a rule without an evaluator, or an invalid facts container, is NOT_EVALUATED (fail closed); an assessment with invalid evidence throws ASSESSMENT_INVALID', () => {
    const { access } = collect();
    const sub = toSubset(access);
    const d = descriptor(sub);
    expect(evaluateAgainstPolicy(policyV1(), assessmentOf(d), {}).results.every(r => r.reason === 'NO_EVALUATOR')).toBe(true);
    const bad = evaluateAgainstPolicy(policyV1(), { evidence: d.ref, facts: { subset: { nonsense: true } as any } }, buildRiskEvaluators());
    expect(bad.results.every(r => r.outcome === 'NOT_EVALUATED' && r.reason === 'FACTS_INVALID')).toBe(true);
    expect(() => evaluateAgainstPolicy(policyV1(), { evidence: { junk: 1 } as any, facts: {} }, buildRiskEvaluators())).toThrow('ASSESSMENT_INVALID');
    const unknownRulePolicy = createPolicyVersion({ policyId: 'p', createdAtUtc: T0, rules: [{ ruleId: 'NOT_A_RULE', ruleVersion: 1, parameters: {} }, { ruleId: 'PUBLIC_PROJECT_ACCESS', ruleVersion: 9, parameters: {} }] }, null).value as any;
    expect(evaluateAgainstPolicy(unknownRulePolicy, assessmentOf(d), buildRiskEvaluators()).results.map(r => r.reason)).toEqual(['NO_EVALUATOR', 'NO_EVALUATOR']);
  });
});

describe('findings: affected resources, evidence, limitations, guidance keys; no score', () => {
  const run = () => { const { access } = collect(); const d = descriptor(toSubset(access)); return { d, a: assessRisks(policyV1(), assessmentOf(d)) }; };
  it('one finding per (rule, project) with fingerprint "<rule>:<project ID>", the project ID and key label, the evidence reference, endpoints, limitation keys and a guidance key', () => {
    const { d, a } = run();
    const pub = a.findings.filter(f => f.ruleId === 'PUBLIC_PROJECT_ACCESS').map(f => f.projectId).sort();
    expect(pub).toEqual(['100', '105']);
    const f = a.findings.find(x => x.fingerprint === 'PUBLIC_PROJECT_ACCESS:100') as RiskFinding;
    expect(f).toMatchObject({ ruleId: 'PUBLIC_PROJECT_ACCESS', severity: 'HIGH', projectId: '100', keyLabel: 'PUB', guidanceKey: 'risk.public_project_access.guidance', titleKey: 'risk.public_project_access.title', indicative: false });
    expect(f.fingerprint).toBe(findingIdentityOf('PUBLIC_PROJECT_ACCESS', '100'));
    expect(f.evidence).toEqual({ snapshotId: d.ref.snapshotId, contentHash: d.ref.contentHash, hashKind: 'CONTENT_HASH', collectionContext: 'ADMIN_INITIATED', collectedAtUtc: T0 });
    expect(f.evidenceEndpoints).toContain('GET /rest/api/3/permissionscheme?expand=all');
    expect(f.limitationKeys).toEqual(['risk.limit.anonymous_site_setting_not_read']);
    expect(a.findings.find(x => x.ruleId === 'TEAM_MANAGED_INDICATIVE')).toMatchObject({ projectId: '106', indicative: true, severity: 'INFO' });
    expect(a.findings.find(x => x.fingerprint === 'GROUP_PROJECT_ADMINISTRATION:103')?.detail).toEqual(['group:role-admins:role:Administrators']);
  });
  it('the fingerprint is stable across runs and across a key rename; it changes when the project ID changes (a key is a label, never an identity)', () => {
    const { access } = collect();
    const renamed = PROJECTS.map(p => (p.id === '100' ? { ...p, key: 'RENAMED' } : p));
    const a1 = assessRisks(policyV1(), assessmentOf(descriptor(toSubset(access))));
    const a2 = assessRisks(policyV1(), assessmentOf(descriptor(toSubset(access, { projects: renamed }), { id: 'snap-risk-2' })));
    expect(a2.findings.map(f => f.fingerprint)).toEqual(a1.findings.map(f => f.fingerprint));
    expect(a2.findings.find(f => f.fingerprint === 'PUBLIC_PROJECT_ACCESS:100')?.keyLabel).toBe('RENAMED');
    expect(a1.findings.every(f => !f.fingerprint.endsWith(':PUB') && !f.fingerprint.endsWith(':RENAMED'))).toBe(true);      // the key never appears in a fingerprint
  });
  it('contains no numeric score, grade, rank or composite field anywhere in a finding or the assessment; severity is a fixed label per rule', () => {
    const { a } = run();
    const keys = new Set<string>();
    const walk = (v: unknown) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.add(k); walk(x); } };
    walk(a.findings); walk(a.evaluation);
    for (const k of keys) expect(k).not.toMatch(/score|grade|rating|index|rank|weight|probab|confidence/i);
    expect(new Set(a.findings.filter(f => f.ruleId === 'PUBLIC_PROJECT_ACCESS').map(f => f.severity))).toEqual(new Set(['HIGH']));
  });
  it('contains no personal data: group and role names only, never an account id or e-mail', () => {
    const { a } = run();
    expect(JSON.stringify(a)).not.toMatch(/accountId|@[a-z]/i);
  });
  it('projects whose permission data was not read are listed as NOT evaluated, never as "no finding"; they are absent from evaluatedProjectIds', () => {
    const { access } = collect();
    const a = assessRisks(policyV1(), assessmentOf(descriptor(toSubset(access, { skipAccess: ['PUB', 'OK'] }))));
    expect(a.projectsNotEvaluated).toEqual(['100', '107']);
    expect(a.evaluatedProjectIds).not.toContain('100');
    expect(a.findings.some(f => f.projectId === '100')).toBe(false);
  });
  it('DIRECT_USER_GRANTS honours the policy parameter minDirectGrants and defaults to 1', () => {
    const { access } = collect();
    const base = assessRisks(policyV1(), assessmentOf(descriptor(toSubset(access))));
    expect(base.findings.filter(f => f.ruleId === 'DIRECT_USER_GRANTS').map(f => f.projectId)).toEqual(['104', '105']);
    const strict = createRiskPolicy({ policyId: 'risk-default', createdAtUtc: '2026-12-07T10:00:00.000Z', parameters: { DIRECT_USER_GRANTS: { minDirectGrants: 2 } } }, policyV1()).value as any;
    expect(assessRisks(strict, assessmentOf(descriptor(toSubset(access)))).findings.filter(f => f.ruleId === 'DIRECT_USER_GRANTS').map(f => f.projectId)).toEqual(['104']);
    const junk = createPolicyVersion({ policyId: 'p', createdAtUtc: T0, rules: [{ ruleId: 'DIRECT_USER_GRANTS', ruleVersion: 1, parameters: { minDirectGrants: -4 } }] }, null).value as any;
    expect(assessRisks(junk, assessmentOf(descriptor(toSubset(access)))).findings.length).toBe(2);        // an invalid parameter falls back to the default 1, never to "everything" or "nothing"
  });
  it('prioritise orders by severity, then by first-seen (older first), then fingerprint: a pure ordering, not a score', () => {
    const { a } = run();
    const p = prioritise(a.findings);
    expect(p.map(f => SEVERITY_RANK[f.severity])).toEqual([...p.map(f => SEVERITY_RANK[f.severity])].sort((x, y) => x - y));
    const sameSev = a.findings.filter(f => f.severity === 'INFO');
    const seen = new Map(sameSev.map((f, i) => [f.fingerprint, `2026-11-0${(i % 5) + 1}T00:00:00.000Z`] as [string, string]));
    const ordered = prioritise(sameSev, seen);
    const times = ordered.map(f => seen.get(f.fingerprint) as string);
    expect(times).toEqual([...times].sort());
    expect(prioritise(a.findings).map(f => f.fingerprint)).toEqual(prioritise([...a.findings].reverse()).map(f => f.fingerprint));
  });
});

describe('persistent risk lifecycle input for Lane 3B', () => {
  it('carries the present fingerprints, the rule statuses, the evaluated project IDs and an input hash; it is deterministic', () => {
    const { access } = collect();
    const asm = assessmentOf(descriptor(toSubset(access)));
    const a = assessRisks(policyV1(), asm);
    const i1 = buildRiskLifecycleInput(a, asm), i2 = buildRiskLifecycleInput(assessRisks(policyV1(), asm), asm);
    expect(i1.inputHash).toBe(i2.inputHash);
    expect(i1.present.map(p => p.fingerprint)).toEqual(a.findings.map(f => f.fingerprint));
    expect(i1.ruleStatuses.length).toBe(RISK_RULE_IDS.length);   // R76: was 5
    expect(i1.evaluatedProjectIds.length).toBe(8);
    expect(i1).toMatchObject({ schemaVersion: 1, evaluatedProjectIdsTruncated: false, policy: { policyId: 'risk-default', version: 1 } });
    expect(JSON.stringify(i1)).not.toMatch(/accountId|@[a-z]/i);
  });
  it('is sufficient for the findingLifecycle semantics: RESOLVED_VERIFIED only when the rule was evaluated, the project ID was evaluated, and the fingerprint is gone; a NOT_EVALUATED rule or an unevaluated project never resolves', () => {
    const { access } = collect();
    const before = buildRiskLifecycleInput(assessRisks(policyV1(), assessmentOf(descriptor(toSubset(access)))), assessmentOf(descriptor(toSubset(access))));
    const olderKeys = before.present.map(p => `${p.ruleId}:${PROJECTS.find(x => x.id === p.projectId)?.key}`);
    const olderIds = Object.fromEntries(before.present.map(p => [PROJECTS.find(x => x.id === p.projectId)?.key as string, p.projectId]));
    // newer assessment: PUB was fixed (scheme closed), ALL not read this time
    const fixed = access.map(a => (a.key === 'PUB' ? buildProjectAccess({ key: 'PUB', name: 'Project PUB', style: 'classic' }, { id: '1', name: 'closed', permissions: SCHEMES.closed }, ROLES) : a));
    const asm2 = assessmentOf(descriptor(toSubset(fixed, { skipAccess: ['ALL'] }), { id: 'snap-risk-2' }));
    const after = buildRiskLifecycleInput(assessRisks(policyV1(), asm2), asm2);
    const evaluatedRule = (r: string) => after.ruleStatuses.find(x => x.ruleId === r)?.outcome !== 'NOT_EVALUATED';
    expect(after.ruleStatuses.every(r => r.outcome !== 'NOT_EVALUATED')).toBe(true);
    const newer = {
      grantsStatus: 'EVALUATED', hasCoverage: true, permissionSchemesState: 'COMPLETE', identityComplete: true,
      inventoryIds: new Set(PROJECTS.map(p => p.id)), evaluatedIds: new Set(after.evaluatedProjectIds), findingIdentities: new Set(after.present.map(p => p.fingerprint)),
    };
    const c = classifyFindings(olderKeys.filter(k => evaluatedRule(k.split(':')[0])), olderIds, newer as any);
    expect(c.resolved).toContain('PUBLIC_PROJECT_ACCESS:PUB');                    // evaluated rule, evaluated project, fingerprint gone
    expect(c.riskRemains).toContain('ANY_LOGGED_IN_BROWSE:LOG');
    expect(c.verificationFailed).toEqual(expect.arrayContaining(['PUBLIC_PROJECT_ACCESS:ALL', 'ANY_LOGGED_IN_BROWSE:ALL']));   // ALL was not evaluated now: never "resolved"
    expect(c.resolved.some(k => k.endsWith(':ALL'))).toBe(false);
  });
  it('lists NOT_EVALUATED rules so that absence of a finding is never read as resolution; a very large evaluated set is flagged truncated and carries no list (no absence may be concluded)', () => {
    const { access } = collect();
    const sub = toSubset(access);
    const partial = assessmentOf(descriptor(sub, { datasets: { ...ALL, projectRoles: { state: 'PARTIAL', freshness: 'FRESH', readAtUtc: T0 } } }));
    const input = buildRiskLifecycleInput(assessRisks(policyV1(), partial), partial);
    expect(input.ruleStatuses.every(r => r.outcome === 'NOT_EVALUATED')).toBe(true);
    expect(input.present).toEqual([]);
    const fake: any = { evaluation: { policyId: 'p', policyVersion: 1, policyHash: sha256Hex('p'), evaluationHash: sha256Hex('e'), assessmentHash: sha256Hex('a'), results: [] }, findings: [], notEvaluated: [], projectsNotEvaluated: [], evaluatedProjectIds: Array.from({ length: MAX_LIFECYCLE_PROJECT_IDS + 1 }, (_, i) => String(i)) };
    const big = buildRiskLifecycleInput(fake, partial);
    expect(big).toMatchObject({ evaluatedProjectIds: [], evaluatedProjectIdsTruncated: true });
  });
});
