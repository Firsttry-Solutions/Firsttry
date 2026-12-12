/** R76-03 (route to the ops-access journey): the PURE part. A policy access violation names the exact holder it concerns; only a holder the access lane can address makes the recommendation executable (NARROW_ACCESS with a REMOVE_GRANT change), anything else stays a review item with the blocker named. Synthetic data only. */
import { describe, it, expect } from 'vitest';
import { buildEnforcementPolicy, evaluateEnforcementPolicy, recommendViolations, type RuleReport, type Violation } from '../../../../src/domain/enterprise/opintel/policyEnforcement';
import { itemOfRecommendation, itemOk, REMOVE_OPS } from '../../../../src/domain/enterprise/opintel/journeyItems';
import { buildInventoryPayload, type LoadedInventory } from '../../../../src/domain/enterprise/inventory/inventory';
import { buildComparableSubset, buildDescriptor, comparableSubsetHash } from '../../../../src/domain/enterprise/drift/comparableSubset';
import { buildProjectAccess } from '../../../../src/resolvers/accessGrants';
import { COVERAGE_DATASETS } from '../../../../src/resolvers/coverage';

const T0 = '2026-12-01T00:00:00.000Z', NOW = Date.parse('2026-12-10T00:00:00.000Z');
const policy = (mode: 'ENFORCE_WITH_APPROVAL' | 'EVALUATION_ONLY') => { const p = buildEnforcementPolicy([{ ruleId: 'PE_NO_PUBLIC_GRANTS', mode }], T0, null); if (!p.ok) throw new Error(p.errors.join()); return p.value; };
const inventory = (): LoadedInventory => ({ payload: buildInventoryPayload({ seq: 1, runId: null, runContentHash: null, accounts: null, groupNames: null, fields: { complete: true, reason: null, items: [] } as never, trashed: null, listsState: 'LOADED' } as never), fields: [], trashed: null, listsState: 'LOADED' } as never);
function descriptor(perms: unknown[]) {
  const roles = new Map<string, { name: string; groups: string[]; userCount: number }>();
  const a = buildProjectAccess({ key: 'PUB', name: 'P PUB', style: 'classic' }, { id: '7', name: 's', permissions: perms as never }, roles);
  const sub = buildComparableSubset({ inventory: [{ id: '100', key: 'PUB', name: 'P PUB', style: 'classic', schemeId: '7' }], access: [{ projectId: '100', browse: a.browse as never, administer: a.administer as never }], adminGroups: [], totals: { accounts: 1, globalAdmins: 1, accountsByType: { atlassian: 1 } } });
  if (!sub.ok) throw new Error('subset');
  const datasets = Object.fromEntries(COVERAGE_DATASETS.map((d) => [d, { state: 'COMPLETE', freshness: 'FRESH', readAtUtc: T0 }])) as never; const states = Object.fromEntries(COVERAGE_DATASETS.map((d) => [d, 'COMPLETE']));
  const d = buildDescriptor({ ref: { snapshotId: 'run-1', contentHash: comparableSubsetHash(sub.value), hashKind: 'CONTENT_HASH', evidenceSchemaVersion: 'ecl.snapshot@2', collectionContext: 'ADMIN_INITIATED', collectedAtUtc: T0, coverage: { legacy: false, overall: 'COMPLETE', datasets: states, projectsBasis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID', historyTruncated: false, projectIdentityPresent: true } } as never, datasets, subset: sub.value });
  if (!d.ok) throw new Error('descriptor'); return d.value;
}
const recs = (p: ReturnType<typeof policy>, reports: RuleReport[]) => recommendViolations({ policy: p, reports, activeExceptions: [], inventoryHash: 'a'.repeat(64), nowUtc: T0 });
const report = (vs: Violation[], mode: RuleReport['mode'] = 'ENFORCE_WITH_APPROVAL'): RuleReport => ({ ruleId: 'PE_NO_PUBLIC_GRANTS', mode, outcome: 'FAIL', reason: null, violations: vs, violationTotal: vs.length, coverageLimits: [] });
const viol = (over: Partial<Violation> = {}): Violation => ({ ruleId: 'PE_NO_PUBLIC_GRANTS', section: 'project', subjectId: 'PUBLIC_PROJECT_ACCESS:100', subjectName: 'PUB', detail: 'x', remediation: 'NARROW_ACCESS', executable: false, fieldType: null, ...over });

describe('R76-03: access violations carry the exact holder they concern', () => {
  it('the evaluator names the scheme, permission and holder from the stored evidence (anyone / any logged in); the grant is addressable by the access lane, with the impact from the same run', () => {
    const p = policy('ENFORCE_WITH_APPROVAL'); const [r] = evaluateEnforcementPolicy({ policy: p, current: inventory(), baseline: null, access: descriptor([{ permission: 'BROWSE_PROJECTS', holder: { type: 'anyone' } }]), nowMs: NOW });
    expect(r.outcome).toBe('FAIL'); expect(r.violations[0].accessHolder).toMatchObject({ schemeId: '7', permission: 'BROWSE_PROJECTS', holderType: 'anyone', holderParameter: '-', projectsOnScheme: 1, projectsRead: 1 });
    const rec = recs(p, [r]).recommendations[0]; expect(rec.proposal.intent).toBe('NARROW_ACCESS'); expect(rec.proposal.change).toEqual({ op: 'REMOVE_GRANT', schemeId: '7', permission: 'BROWSE_PROJECTS', holderType: 'anyone', holderParameter: '-' }); expect(itemOk(itemOfRecommendation(rec, REMOVE_OPS))).toBe(true);
  });
  it('a finding whose holder cannot be identified (no scheme known, unnamed or foreign holder type) stays a REVIEW item with the blocker named', () => {
    const rec = recs(policy('ENFORCE_WITH_APPROVAL'), [report([viol({ accessHolder: { schemeId: '7', permission: 'BROWSE_PROJECTS', holderType: 'user', holderParameter: 'x' } }), viol({ subjectId: 'ANY_LOGGED_IN_BROWSE:100' })])]).recommendations;
    expect(rec).toHaveLength(2); const withHolder = rec.find((r) => r.proposal.limitations.join(' ').includes('ACCESS_HOLDER_NOT_ADDRESSABLE'))!; expect(withHolder.proposal.intent).toBe('REVIEW_ONLY'); expect(withHolder.proposal.change).toBeNull();
    const none = rec.find((r) => !r.proposal.limitations.join(' ').includes('ACCESS_HOLDER_NOT_ADDRESSABLE'))!; expect(none.proposal.intent).toBe('REVIEW_ONLY'); expect(itemOk(itemOfRecommendation(none, REMOVE_OPS))).toBe(false);
  });
  it('a holder the lane CAN address (group, role, application role with a name) becomes NARROW_ACCESS with one exact REMOVE_GRANT change, proposed by the system job; nothing is executed here', () => {
    const p = policy('ENFORCE_WITH_APPROVAL'); const v = viol({ accessHolder: { schemeId: '7', permission: 'BROWSE_PROJECTS', holderType: 'group', holderParameter: 'temp-contractors' } });
    const rec = recs(p, [report([v])]).recommendations[0]; expect(rec.proposal.kind).toBe('POLICY_VIOLATION'); expect(rec.proposal.intent).toBe('NARROW_ACCESS'); expect(rec.proposal.executable).toBe(true);
    expect(rec.proposal.change).toEqual({ op: 'REMOVE_GRANT', schemeId: '7', permission: 'BROWSE_PROJECTS', holderType: 'group', holderParameter: 'temp-contractors' }); expect(rec.lifecycle.state).toBe('PROPOSED'); expect(rec.lifecycle.proposedBy.kind).toBe('SYSTEM_JOB');
    const o = itemOfRecommendation(rec, REMOVE_OPS); expect(itemOk(o)).toBe(true); expect(rec.proposal.evidence).toContain('rule:PE_NO_PUBLIC_GRANTS');
  });
  it('EVALUATION_ONLY raises nothing even for an addressable holder; a person-shaped or empty holder is never made executable', () => {
    const v = viol({ accessHolder: { schemeId: '7', permission: 'BROWSE_PROJECTS', holderType: 'group', holderParameter: 'g' } });
    expect(recs(policy('EVALUATION_ONLY'), [report([v], 'EVALUATION_ONLY')]).recommendations).toEqual([]);
    for (const bad of [{ holderType: 'user', holderParameter: 'x' }, { holderType: 'group', holderParameter: '' }, { holderType: 'anyone', holderParameter: '' }, { holderType: 'anyLoggedIn', holderParameter: 'x' }]) {
      const rec = recs(policy('ENFORCE_WITH_APPROVAL'), [report([viol({ accessHolder: { schemeId: '7', permission: 'BROWSE_PROJECTS', ...bad } as never })])]).recommendations[0]; expect(rec.proposal.intent, JSON.stringify(bad)).toBe('REVIEW_ONLY'); expect(rec.proposal.change).toBeNull();
    }
  });
});
