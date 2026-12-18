/**
 * R76c evaluation-policy upgrade, hostile, through the REGISTERED keys: explicit versus default classification, notice with the exact missing rules, preview that mutates nothing, attributed
 * confirmation (admin, licence, identity persistence, compare-and-set, replay, concurrency), decline that persists and re-surfaces only for a newer offer, historic data byte-identical,
 * the advisory (shadow) evaluation labelled and never counted, tenant isolation.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { KEY_FAMILIES } from '../../../src/domain/enterprise/storageKeys';
import { RISK_RULE_IDS, createRiskPolicy } from '../../../src/domain/enterprise/policy/riskRules';
import { COVERAGE_DATASETS } from '../../../src/resolvers/coverage';
import { buildComparableSubset, buildDescriptor, comparableSubsetHash } from '../../../src/domain/enterprise/drift/comparableSubset';
import { buildProjectAccess } from '../../../src/domain/enterprise/grantAnalysis';
import { decideUpgrade, previewView, readUpgradeState, shadowEvaluate, reassess } from '../../../src/infra/enterprise/policyUpgradeService';
import { latestDefaultPolicy } from '../../../src/infra/enterprise/evaluationPolicy';
import { ADVISORY_LABEL } from '../../../src/domain/enterprise/policyUpgrade';
import { NO_ACTOR } from '../../../src/domain/enterprise/actorRef';

const OLD = RISK_RULE_IDS.filter((r) => r !== 'OPEN_PROJECT_ADMINISTRATION').map((ruleId) => ({ ruleId, ruleVersion: 1, parameters: ruleId === 'DIRECT_USER_GRANTS' ? { minDirectGrants: 4 } : {} }));
const LATEST_HASH = latestDefaultPolicy().contentHash;
type A = ReturnType<typeof makeAcceptance>;
const snap = (a: A) => { const out: Record<string, unknown> = {}; for (const f of ['POLICY_VERSION', 'POLICY_EVAL', 'ACTOR_LINK'] as const) for (const k of a.rt.world.kvs.rawKeys(KEY_FAMILIES[f].prefix)) out[k] = JSON.stringify(a.rt.world.kvs.rawGet(k)); return out; };
async function explicit(a: A, who = {}) {
  expect((await a.call('ft_createPolicyVersion_v1', { policyId: 'cust', expectedVersion: 0, rules: OLD }, who)).ok).toBe(true);
  expect((await a.call('ft_selectEvaluationPolicy_v1', { policyId: 'cust', policyVersion: 1, expectedSelection: 0 }, who)).data.status).toBe('APPLIED');
}
const accept = (a: A, p: Record<string, unknown> = {}, who = {}) => a.call('ft_acceptPolicyUpgrade_v1', { expectedSelection: 1, offeredPolicyHash: LATEST_HASH, ...p }, who);
const decline = (a: A, p: Record<string, unknown> = {}, who = {}) => a.call('ft_declinePolicyUpgrade_v1', { expectedSelection: 1, offeredPolicyHash: LATEST_HASH, ...p }, who);


describe('SF-P2: a damaged stored decline is reported, not read as "never declined"', () => {
  it('a healthy decline stays DECLINED with no status; a damaged decline record shows the offer again AND says the decline record is unreadable', async () => {
    const a = makeAcceptance({ identity: 'ON' }); await explicit(a);
    expect((await decline(a)).ok).toBe(true);
    const healthy = await a.call('ft_getPolicyUpgradeNotice_v1', {});
    expect(healthy.data).toMatchObject({ noticeState: 'DECLINED', declineRecordStatus: null });
    const key = a.rt.world.kvs.rawKeys(KEY_FAMILIES.POLICY_EVAL.prefix).find((k) => (a.rt.world.kvs.rawGet(k) as any)?.payload?.event === 'POLICY_UPGRADE_DECISION')!;
    a.rt.world.kvs.rawSet(key, '{not json');
    const n = await a.call('ft_getPolicyUpgradeNotice_v1', {});
    expect(n.data).toMatchObject({ noticeState: 'AVAILABLE', declineRecordStatus: 'UNREADABLE' });
    a.rt.world.kvs.rawSet(key, { junk: true });
    expect((await a.call('ft_getPolicyUpgradeNotice_v1', {})).data).toMatchObject({ noticeState: 'AVAILABLE', declineRecordStatus: 'UNREADABLE' });
  });
  it('an offer that was never declined has no status', async () => {
    const a = makeAcceptance({ identity: 'ON' }); await explicit(a);
    expect((await a.call('ft_getPolicyUpgradeNotice_v1', {})).data).toMatchObject({ noticeState: 'AVAILABLE', declineRecordStatus: null });
  });
});
