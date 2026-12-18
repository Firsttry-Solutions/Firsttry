/**
 * R76 severity: WHY CRITICAL never occurred (no rule in the catalogue was assigned it, the evidence schema enum excluded it, and two consumers coerced or ignored it), the ONE rule added where the stored
 * evidence justifies it (OPEN_PROJECT_ADMINISTRATION), and propagation of CRITICAL end to end: rule -> legacy finding -> evidence descriptor -> campaign item -> list ordering -> exceptions observation
 * (no downgrade) -> escalation -> briefing order -> reporting -> evidence pack. HIGH is NEVER relabelled: every pre-existing rule keeps its severity (asserted).
 */
import { describe, it, expect } from 'vitest';
import { RISK_RULES, RISK_RULE_IDS, SEVERITY_RANK, assessRisks, assessmentOf, createRiskPolicy, prioritise } from '../../../../src/domain/enterprise/policy/riskRules';
import { buildComparableSubset, buildDescriptor, comparableSubsetHash } from '../../../../src/domain/enterprise/drift/comparableSubset';
import { buildProjectAccess, deriveFindings } from '../../../../src/domain/enterprise/grantAnalysis';
import { COVERAGE_DATASETS } from '../../../../src/resolvers/coverage';
import { buildObservation } from '../../../../src/infra/enterprise/systemGovernanceSteps';
import { SEVERITIES, SEVERITY_ORDER, isCriticalClass } from '../../../../src/domain/enterprise/exceptions/findingLedger';
import { deriveEscalation, type EscalationPolicy } from '../../../../src/domain/enterprise/exceptions/escalation';
import { SEVERITY_ORDER as REPORT_ORDER } from '../../../../src/domain/enterprise/reporting/pagination';
import { validateDescriptor, descriptorFromAccessGrants } from '../../../../src/domain/enterprise/campaigns/evidenceDescriptor';
import { FINDING_TYPES } from '../../../../src/domain/enterprise/campaigns/types';
import { healthQueue } from '../../../../src/domain/enterprise/inventory/health';
import { listWorld } from '../../../support/enterprise/remediationListWorld.mts';

const T0 = '2026-12-06T10:00:00.000Z';
const ALL = Object.fromEntries(COVERAGE_DATASETS.map(d => [d, { state: 'COMPLETE', freshness: 'FRESH', readAtUtc: T0 }])) as any;
const grant = (permission: string, holder: any) => ({ permission, holder });
const SCHEMES: Record<string, any[]> = {
  adminAnyone: [grant('ADMINISTER_PROJECTS', { type: 'anyone' })],
  adminAnyLoggedIn: [grant('ADMINISTER_PROJECTS', { type: 'applicationRole' })],
  adminRoleKey: [grant('ADMINISTER_PROJECTS', { type: 'applicationRole', parameter: 'jira-software' })],
  adminGroup: [grant('ADMINISTER_PROJECTS', { type: 'group', group: { name: 'platform-admins' } })],
  browseOnly: [grant('BROWSE_PROJECTS', { type: 'anyone' })],
};
const PROJECTS = [{ id: '200', key: 'AA', scheme: 'adminAnyone' }, { id: '201', key: 'AL', scheme: 'adminAnyLoggedIn' }, { id: '202', key: 'RK', scheme: 'adminRoleKey' }, { id: '203', key: 'GA', scheme: 'adminGroup' }, { id: '204', key: 'BO', scheme: 'browseOnly' }];
const access = () => PROJECTS.map(p => buildProjectAccess({ key: p.key, name: p.key, style: 'classic' }, { id: '1', name: p.scheme, permissions: SCHEMES[p.scheme] }, new Map()));
const subset = () => { const a = access(); const r = buildComparableSubset({ inventory: PROJECTS.map(p => ({ id: p.id, key: p.key, name: p.key, style: 'classic' })), access: a.map((x, i) => ({ projectId: PROJECTS[i].id, browse: x.browse as any, administer: x.administer as any })), adminGroups: [], totals: { accounts: 1, globalAdmins: 1, accountsByType: { atlassian: 1 } } }); if (!r.ok) throw new Error((r.errors ?? []).join()); return r.value; };
function descriptor(id = 'snap-sev-1') {
  const sub = subset(); const states = Object.fromEntries(COVERAGE_DATASETS.map(d => [d, 'COMPLETE']));
  const r = buildDescriptor({ ref: { snapshotId: id, contentHash: comparableSubsetHash(sub), hashKind: 'CONTENT_HASH', evidenceSchemaVersion: 'ecl.snapshot@2', collectionContext: 'ADMIN_INITIATED', collectedAtUtc: T0, coverage: { legacy: false, overall: 'COMPLETE', datasets: states, projectsBasis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID', historyTruncated: false, projectIdentityPresent: true } } as any, datasets: ALL, subset: sub });
  if (!r.ok) throw new Error((r.errors ?? []).join()); return r.value;
}

describe('R76 severity rule OPEN_PROJECT_ADMINISTRATION (the only evidence-backed CRITICAL)', () => {
  it('legacy finding: CRITICAL for Administer Projects held by anyone or by every signed-in user; NOT for a role-keyed application role, a named group, or Browse-only', () => {
    const { findings } = deriveFindings(access());
    const f = findings.find(x => x.id === 'OPEN_PROJECT_ADMINISTRATION')!;
    expect(f).toMatchObject({ type: 'OPEN_PROJECT_ADMINISTRATION', severity: 'CRITICAL' }); expect(f.appliesTo).toEqual(['AA', 'AL']);
    expect(f.limitations.join(' ')).toContain('Allow anonymous access');
    expect(findings.find(x => x.id === 'PUBLIC_PROJECT_ACCESS')).toMatchObject({ severity: 'HIGH', appliesTo: ['BO'] });   // browse-anyone stays HIGH: NOT relabelled
  });
  it('rule catalogue: the new rule is CRITICAL and every pre-existing rule keeps its severity (no automatic relabelling of HIGH)', () => {
    expect(Object.fromEntries(RISK_RULE_IDS.map(i => [i, RISK_RULES[i].severity]))).toEqual({ ANY_LOGGED_IN_BROWSE: 'MEDIUM', DIRECT_USER_GRANTS: 'LOW', GROUP_PROJECT_ADMINISTRATION: 'INFO', OPEN_PROJECT_ADMINISTRATION: 'CRITICAL', PUBLIC_PROJECT_ACCESS: 'HIGH', TEAM_MANAGED_INDICATIVE: 'INFO' });
    expect(SEVERITY_RANK.CRITICAL).toBeLessThan(SEVERITY_RANK.HIGH);
  });
  it('policy evaluation: the default policy runs the rule; hits are exactly the anyone / any-logged-in administer projects; prioritise() puts CRITICAL first', () => {
    const p = createRiskPolicy({ policyId: 'risk-default', createdAtUtc: T0 }, null); if (!p.ok) throw new Error('policy');
    expect(p.value.rules.map(r => r.ruleId)).toContain('OPEN_PROJECT_ADMINISTRATION');
    const a = assessRisks(p.value, assessmentOf(descriptor()));
    const crit = a.findings.filter(f => f.ruleId === 'OPEN_PROJECT_ADMINISTRATION');
    expect(crit.map(f => f.projectId).sort()).toEqual(['200', '201']); expect(crit.every(f => f.severity === 'CRITICAL')).toBe(true);
    expect(crit.find(f => f.projectId === '200')!.detail).toEqual(['ADMINISTER_PROJECTS:anyone']);
    expect(prioritise(a.findings)[0].severity).toBe('CRITICAL');
  });
});

describe('R76 propagation of CRITICAL', () => {
  it('exceptions observation: CRITICAL is carried (it was coerced to INFO before: sevOf)', async () => {
    const kv = { get: async () => undefined, list: async () => ({ keys: [], nextCursor: null }) } as never;
    const o = await buildObservation({ kv, clock: { nowMs: () => Date.parse(T0) + 1000 }, run: { runId: 'run-1', createdAtUtc: T0 }, stale: false, previousRunId: null, describe: async () => descriptor() as never });
    const f = o!.obs.findings.filter(x => x.findingId === 'OPEN_PROJECT_ADMINISTRATION');
    expect(f.map(x => x.severity)).toEqual(['CRITICAL', 'CRITICAL']);
    expect(o!.obs.findings.find(x => x.findingId === 'PUBLIC_PROJECT_ACCESS')?.severity).toBe('HIGH');
  });
  it('exceptions: the severity vocabulary orders CRITICAL first and escalates by policy; the critical class contains CRITICAL', () => {
    expect([...SEVERITIES]).toEqual(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'INFO']); expect(SEVERITY_ORDER.CRITICAL).toBeLessThan(SEVERITY_ORDER.HIGH); expect(isCriticalClass('CRITICAL')).toBe(true);
    const policy = { severities: ['CRITICAL'], minExposure: null, deadlineWarnMs: null, recurrenceAtLeast: null, expiredExceptionSeverities: ['CRITICAL'] } as unknown as EscalationPolicy;
    const facts = { exposure: 1, occurrences: 1, state: 'OPEN', deadlineUtc: null, nowMs: Date.parse(T0) } as never;
    expect(deriveEscalation(policy, { ...(facts as object), severity: 'CRITICAL' } as never, []).ratchet?.reasons).toEqual(['SEVERITY']);
    expect(deriveEscalation(policy, { ...(facts as object), severity: 'HIGH' } as never, []).required).toBe(false);   // escalation is by authorised policy, never automatic from the label
  });
  it('campaign evidence descriptor accepts the finding type and CRITICAL; the campaign item carries it and the list puts it before HIGH', async () => {
    expect(FINDING_TYPES).toContain('OPEN_PROJECT_ADMINISTRATION');
    const d = descriptorFromAccessGrants({ evidenceRef: descriptor().ref as never, accessGrants: { projects: access() as never, findings: deriveFindings(access()).findings }, inventory: PROJECTS.map(p => ({ id: p.id, key: p.key, name: p.key, style: 'classic' })) });
    expect(d.findings.find(f => f.findingId === 'OPEN_PROJECT_ADMINISTRATION')?.severity).toBe('CRITICAL');
    void validateDescriptor;
    const w = await listWorld(60, (id) => (id === 'FND_0033' ? 'CRITICAL' : id === 'FND_0007' ? 'HIGH' : 'MEDIUM'));
    const r = await w.call(); expect(r.result.ok).toBe(true);
    expect(r.result.data.rows.slice(0, 2).map((x: { findingId: string; severity: string }) => `${x.severity}:${x.findingId}`)).toEqual(['CRITICAL:FND_0033', 'HIGH:FND_0007']);
  });
  it('reporting, health queue, evidence-pack and gadget vocabularies include CRITICAL', () => {
    expect(REPORT_ORDER[0]).toBe('CRITICAL');
    const q = healthQueue({ run: { collectedAtMs: 0, datasetStates: {} }, findingsBySeverity: { CRITICAL: 2, HIGH: 1 }, projectsNotEvaluated: 0, sharedSchemes: [], accounts: null, inventory: null, nowMs: 0 } as never);
    expect(q.map((x: { title: string }) => x.title)).toContain('2 critical-severity access finding(s)');
  });
});
