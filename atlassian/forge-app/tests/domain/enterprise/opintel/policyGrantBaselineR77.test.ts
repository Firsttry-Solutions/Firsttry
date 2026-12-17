/** R77 D07: PE_BASELINE_DRIFT over an explicitly designated immutable committed-run baseline, through the SINGLE existing drift engine (computeDrift). Hostile cases fail closed (NOT_EVALUATED), never "clean". */
import { describe, it, expect } from 'vitest';
import { buildEnforcementPolicy, evaluateEnforcementPolicy, checkRuleParameters } from '../../../../src/domain/enterprise/opintel/policyEnforcement';
import { buildComparableSubset, comparableSubsetHash, type CommittedEvidenceDescriptor } from '../../../../src/domain/enterprise/drift/comparableSubset';
import { validateDescriptor } from '../../../../src/domain/enterprise/drift/comparableSubset';
import { COVERAGE_DATASETS } from '../../../../src/resolvers/coverage';

const COMPLETE = Object.fromEntries(COVERAGE_DATASETS.map((d) => [d, { state: 'COMPLETE', freshness: 'FRESH', readAtUtc: '2026-12-05T10:00:00.000Z' }])) as any;
const PROJ = (id: string, key: string) => ({ id, key, name: key, style: 'classic', isPrivate: false, schemeId: '1' });
function desc(id: string, at: string, grants: Record<string, { anyone?: boolean }>, over: { datasets?: any; schema?: string } = {}): CommittedEvidenceDescriptor {
  const ids = Object.keys(grants);
  const r = buildComparableSubset({ inventory: ids.map((i) => PROJ(i, `K${i}`)), access: ids.map((i) => ({ projectId: i, browse: grants[i], administer: {} })), adminGroups: ['jira-administrators'], totals: { accounts: 10, globalAdmins: 1, accountsByType: { atlassian: 10 } } });
  if (!r.ok) throw new Error((r.errors ?? []).join());
  const datasets = over.datasets ?? COMPLETE; const states = Object.fromEntries(COVERAGE_DATASETS.map((d) => [d, datasets[d].state])); const hash = comparableSubsetHash(r.value);
  const v = validateDescriptor({ ref: { snapshotId: id, contentHash: hash, hashKind: 'CONTENT_HASH', evidenceSchemaVersion: over.schema ?? 'ecl.snapshot@2', collectionContext: 'ADMIN_INITIATED', collectedAtUtc: at, coverage: { legacy: false, overall: Object.values(states).includes('PARTIAL') ? 'PARTIAL' : 'COMPLETE', datasets: states, projectsBasis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID', historyTruncated: false, projectIdentityPresent: true } } as any, commitState: 'COMMITTED', datasets, subset: r.value, subsetHash: hash });
  if (!v.ok) throw new Error((v.errors ?? []).join()); return v.value;
}
const BASE = desc('run-base-01', '2026-12-05T10:00:00.000Z', { '10': {}, '11': {} });
const policy = (over: Record<string, unknown> = { baselineRunId: 'run-base-01', baselineSubsetHash: BASE.subsetHash }) => { const p = buildEnforcementPolicy([{ ruleId: 'PE_BASELINE_DRIFT', mode: 'ENFORCE_WITH_APPROVAL', parameters: over }], '2026-12-01T00:00:00.000Z', null); if (!p.ok) throw new Error(p.errors.join()); return p.value; };
const evalWith = (access: CommittedEvidenceDescriptor | null, baselineAccess: any, pol = policy()) => evaluateEnforcementPolicy({ policy: pol, current: {} as never, baseline: null, access, nowMs: Date.parse('2026-12-06T00:00:00Z'), baselineAccess })[0];

describe('D07 contract: exactly one baseline designation', () => {
  it('accepts the inventory hash alone or the run id with its digest; refuses both, neither, a lone run id, malformed values', () => {
    const H = 'a'.repeat(64); const chk = (parameters: Record<string, unknown>) => checkRuleParameters({ ruleId: 'PE_BASELINE_DRIFT', mode: 'ENFORCE_WITH_APPROVAL', parameters } as never);
    expect(chk({ baselineContentHash: H })).toEqual([]);
    expect(chk({ baselineRunId: 'run-base-01', baselineSubsetHash: H })).toEqual([]);
    expect(chk({ baselineContentHash: H, baselineRunId: 'run-base-01', baselineSubsetHash: H })).toContain('BASELINE_DESIGNATION_AMBIGUOUS');
    expect(chk({ baselineRunId: 'run-base-01' }).length).toBeGreaterThan(0);
    expect(chk({ baselineRunId: 'x', baselineSubsetHash: H })).toContain('BASELINE_RUN_ID_INVALID');
    expect(chk({ baselineRunId: 'run-base-01', baselineSubsetHash: 'zz' })).toContain('BASELINE_SUBSET_HASH_INVALID');
    expect(chk({}).length).toBeGreaterThan(0);
  });
});

describe('D07 evaluation through the existing drift engine', () => {
  it('unchanged grants: PASS; a granted public browse since the baseline: one violation; a removed project is reported', () => {
    expect(evalWith(desc('run-cur-0001', '2026-12-06T00:00:00.000Z', { '10': {}, '11': {} }), BASE).outcome).toBe('PASS');
    const r = evalWith(desc('run-cur-0001', '2026-12-06T00:00:00.000Z', { '10': { anyone: true }, '11': {} }), BASE);
    expect(r.outcome).toBe('FAIL'); expect(r.violations.length).toBeGreaterThan(0); expect(r.violations[0]).toMatchObject({ ruleId: 'PE_BASELINE_DRIFT', section: 'permission_grants', executable: false, remediation: 'REVERT_TO_BASELINE' });
    expect(evalWith(desc('run-cur-0002', '2026-12-06T00:00:00.000Z', { '10': {} }), BASE).outcome).toBe('FAIL');
  });
  it('HOSTILE: missing baseline, missing current evidence, digest mismatch, incomplete grants, incompatible schema -> NOT_EVALUATED with a named reason, never PASS', () => {
    const cur = desc('run-cur-0001', '2026-12-06T00:00:00.000Z', { '10': {}, '11': {} });
    expect(evalWith(cur, 'NOT_FOUND')).toMatchObject({ outcome: 'NOT_EVALUATED', reason: 'BASELINE_RUN_NOT_AVAILABLE' });
    expect(evalWith(cur, null)).toMatchObject({ outcome: 'NOT_EVALUATED', reason: 'BASELINE_RUN_NOT_AVAILABLE' });
    expect(evalWith(null, BASE)).toMatchObject({ outcome: 'NOT_EVALUATED', reason: 'NO_STORED_ACCESS_EVIDENCE' });
    expect(evalWith(cur, desc('run-base-01', '2026-12-05T10:00:00.000Z', { '10': { anyone: true }, '11': {} }))).toMatchObject({ outcome: 'NOT_EVALUATED', reason: 'BASELINE_DIGEST_MISMATCH' });
    const partial = { ...COMPLETE, projectAccess: undefined }; const ds = { ...COMPLETE }; const k = COVERAGE_DATASETS[0]; ds[k] = { state: 'PARTIAL', freshness: 'FRESH', readAtUtc: null }; void partial;
    const inc = desc('run-cur-0003', '2026-12-06T00:00:00.000Z', { '10': {}, '11': {} }, { datasets: ds });
    const r = evalWith(inc, BASE); expect(r.outcome).toBe('NOT_EVALUATED'); expect(r.reason).toBe('BASELINE_NOT_COMPARABLE');
    const other = desc('run-cur-0004', '2026-12-06T00:00:00.000Z', { '10': {}, '11': {} }, { schema: 'ecl.snapshot@1' });
    expect(evalWith(other, BASE).outcome).toBe('NOT_EVALUATED');
  });
  it('existing inventory-hash baseline behaviour is unchanged (no baselineAccess needed; the old limitation text is kept)', () => {
    const p = policy({ baselineContentHash: 'b'.repeat(64) });
    const r = evaluateEnforcementPolicy({ policy: p, current: {} as never, baseline: 'NOT_FOUND', access: null, nowMs: 0 })[0];
    expect(r).toMatchObject({ outcome: 'NOT_EVALUATED', reason: 'BASELINE_SNAPSHOT_NOT_AVAILABLE' });
  });
});
