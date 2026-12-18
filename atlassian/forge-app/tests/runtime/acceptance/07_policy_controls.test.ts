/** R68 E06 (policy authoring) and E14 (evidence-to-objective map, no certification claim), through the registered keys. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { world } from '../../support/runtime/governanceWorld.mts';
import { findProhibitedClaims } from '../../../src/domain/enterprise/reporting/claimsGuard';
import { CONTROL_MAP_STATEMENT } from '../../../src/resolvers/enterprise/modules/policy';

const RULES = [{ ruleId: 'PUBLIC_PROJECT_ACCESS', ruleVersion: 1, parameters: { minSeverity: 'HIGH' } }, { ruleId: 'ANY_LOGGED_IN_BROWSE', ruleVersion: 1, parameters: {} }];
describe('E06 policy authoring', () => {
  it('versions are immutable and linked; replay, stale expectedVersion, unknown rules and unknown fields are refused; reads list them', async () => {
    const a = makeAcceptance({ identity: 'ON' });
    const v1 = await a.call('ft_createPolicyVersion_v1', { policyId: 'access-default', expectedVersion: 0, rules: RULES });
    expect(v1, JSON.stringify(v1).slice(0, 300)).toMatchObject({ ok: true, data: { status: 'APPLIED', version: 1, previous: null } });
    expect(await a.call('ft_createPolicyVersion_v1', { policyId: 'access-default', expectedVersion: 0, rules: RULES })).toMatchObject({ ok: true, data: { status: 'REPLAY', version: 1 } });
    expect(await a.call('ft_createPolicyVersion_v1', { policyId: 'access-default', expectedVersion: 0, rules: [RULES[0]] })).toMatchObject({ ok: false, code: 'CONFLICT' });   // version 1 exists with other content
    const v2 = await a.call('ft_createPolicyVersion_v1', { policyId: 'access-default', expectedVersion: 1, rules: [RULES[0]] });
    expect(v2).toMatchObject({ ok: true, data: { status: 'APPLIED', version: 2, previous: { version: 1, contentHash: v1.data.contentHash } } });
    expect(await a.call('ft_createPolicyVersion_v1', { policyId: 'access-default', expectedVersion: 1, rules: [RULES[0]] })).toMatchObject({ ok: true, data: { status: 'REPLAY', version: 2 } });
    expect(await a.call('ft_createPolicyVersion_v1', { policyId: 'access-default', expectedVersion: 2, rules: [RULES[0]] })).toMatchObject({ ok: false, code: 'REQUEST_REFUSED', reasons: ['NO_CHANGE'] });
    expect(await a.call('ft_createPolicyVersion_v1', { policyId: 'access-default', expectedVersion: 9, rules: RULES })).toMatchObject({ ok: false, code: 'PREVIOUS_VERSION_NOT_FOUND' });
    for (const bad of [{ ...RULES[0], ruleId: 'ANYTHING' }, { ...RULES[0], ruleVersion: 7 }, { ruleId: 'PUBLIC_PROJECT_ACCESS', ruleVersion: 1 }]) expect(await a.call('ft_createPolicyVersion_v1', { policyId: 'p-bad', expectedVersion: 0, rules: [bad] })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await a.call('ft_createPolicyVersion_v1', { policyId: 'p-bad', expectedVersion: 0, rules: RULES, actor: 'x' })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await a.call('ft_createPolicyVersion_v1', { policyId: 'p-lic', expectedVersion: 0, rules: RULES }, { license: { active: false } })).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    const l = await a.call('ft_listPolicyVersions_v1', { policyId: 'access-default' });
    expect(l.data.versions.map((x: { version: number }) => x.version)).toEqual([1, 2]);
    a.transport.script = 'NOT_ADMIN';
    expect(await a.call('ft_createPolicyVersion_v1', { policyId: 'p-na', expectedVersion: 0, rules: RULES })).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  });
});
describe('E14 evidence-to-objective map (no certification)', () => {
  it('states NO_EVIDENCE on an empty installation and EVIDENCE_PRESENT with counts after the governed flow; the statement and every text pass the claims guard', async () => {
    const empty = makeAcceptance({ identity: 'ON' });
    const e = await empty.call('ft_getControlEvidenceMap_v1', {});
    expect(e).toMatchObject({ ok: true, data: { statement: CONTROL_MAP_STATEMENT } });
    expect(e.data.objectives.every((o: { state: string }) => o.state === 'NO_EVIDENCE' || o.state === 'NOT_AVAILABLE')).toBe(true);
    const w = await world();
    await w.a.call('ft_campAssign_v1', { campaignId: w.campaignId, requestId: 'assign-request-7001', assignments: [{ itemId: w.itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, w.who('admin'));
    const d = await w.gcall('ft_recordDecision_v1', 'reviewer', { reviewItemId: w.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: '10001', outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', expectedEvidenceContentHash: w.base.canonicalHash, proposedExpiresAtUtc: new Date(w.a.rt.ports.clock.nowMs() + 60 * 86_400_000).toISOString() });
    await w.gcall('ft_recordApproval_v1', 'approver', { subjectKind: 'ITEM', subjectId: w.itemId, targetRecordId: d.data.primaryRecordId, targetContentHash: d.data.primaryContentHash, outcome: 'APPROVED' });
    const m = await w.a.call('ft_getControlEvidenceMap_v1', {}, w.who('admin'));
    const by = Object.fromEntries(m.data.objectives.map((o: { objectiveId: string }) => [o.objectiveId, o]));
    expect(by.ACCESS_REVIEW_CAMPAIGNS).toMatchObject({ state: 'EVIDENCE_PRESENT', count: 1 });
    expect(by.REVIEW_DECISIONS).toMatchObject({ state: 'EVIDENCE_PRESENT', count: 1 });
    expect(by.INDEPENDENT_APPROVAL).toMatchObject({ state: 'EVIDENCE_PRESENT', count: 1 });
    expect(by.REMEDIATION_TRACKED).toMatchObject({ state: 'NO_EVIDENCE', count: 0 });
    const text = JSON.stringify(m.data);
    expect(findProhibitedClaims(text), JSON.stringify(findProhibitedClaims(text))).toEqual([]);
    expect(text).not.toMatch(/PASS|FAIL|score|SOC|ISO/i);
  }, 120000);
});

describe('E06 authored policy as the scheduled-evaluation policy', () => {
  const pevs = (a: ReturnType<typeof makeAcceptance>) => a.rt.world.kvs.rawKeys('ft:gov:v1:pev:').map((k) => (a.rt.world.kvs.rawGet(k) as any).payload).filter((p) => p.event === 'POLICY_EVALUATION');
  it('selection is versioned, hash-linked, audited and refuses stale, unknown, repeated and hostile requests; the default applies until one is selected', async () => {
    const a = makeAcceptance({ identity: 'ON' });
    expect(await a.call('ft_getEvaluationPolicy_v1', {})).toMatchObject({ ok: true, data: { source: 'DEFAULT', policyId: 'firsttry-default-risk', selectionSeq: null, fallbackReason: null } });
    const v1 = await a.call('ft_createPolicyVersion_v1', { policyId: 'sched-policy', expectedVersion: 0, rules: RULES });
    expect(await a.call('ft_selectEvaluationPolicy_v1', { policyId: 'sched-policy', policyVersion: 9, expectedSelection: 0 })).toMatchObject({ ok: false, code: 'POLICY_VERSION_NOT_FOUND' });
    expect(await a.call('ft_selectEvaluationPolicy_v1', { policyId: 'sched-policy', policyVersion: 1, expectedSelection: 3 })).toMatchObject({ ok: false, code: 'CONFLICT' });
    for (const bad of [{ policyId: '_evaluation-selection', policyVersion: 1, expectedSelection: 0 }, { policyId: 'sched-policy', policyVersion: 1, expectedSelection: 0, actor: 'x' }, { policyId: 'sched-policy', policyVersion: 0, expectedSelection: 0 }, { policyId: 'sched-policy', policyVersion: 1, expectedSelection: -1 }])
      expect(await a.call('ft_selectEvaluationPolicy_v1', bad)).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    const s1 = await a.call('ft_selectEvaluationPolicy_v1', { policyId: 'sched-policy', policyVersion: 1, expectedSelection: 0 });
    expect(s1).toMatchObject({ ok: true, data: { status: 'APPLIED', seq: 1, policyVersion: 1, reevaluationTriggers: ['POLICY_CHANGED'] } });
    expect(await a.call('ft_selectEvaluationPolicy_v1', { policyId: 'sched-policy', policyVersion: 1, expectedSelection: 0 })).toMatchObject({ ok: true, data: { status: 'REPLAY', seq: 1 } });
    expect(await a.call('ft_selectEvaluationPolicy_v1', { policyId: 'sched-policy', policyVersion: 1, expectedSelection: 1 })).toMatchObject({ ok: false, code: 'REQUEST_REFUSED', reasons: ['NO_CHANGE'] });
    const v2 = await a.call('ft_createPolicyVersion_v1', { policyId: 'sched-policy', expectedVersion: 1, rules: [RULES[0]] });
    expect(await a.call('ft_selectEvaluationPolicy_v1', { policyId: 'sched-policy', policyVersion: 2, expectedSelection: 1 })).toMatchObject({ ok: true, data: { status: 'APPLIED', seq: 2 } });
    expect(await a.call('ft_getEvaluationPolicy_v1', {})).toMatchObject({ ok: true, data: { source: 'AUTHORED', policyId: 'sched-policy', policyVersion: 2, policyContentHash: v2.data.contentHash, selectionSeq: 2, ruleIds: ['PUBLIC_PROJECT_ACCESS'] } });
    expect(v1.ok).toBe(true);
    // the selection entries are immutable and linked
    const e1 = a.rt.world.kvs.rawGet('ft:gov:v1:policy:_evaluation-selection:0000000001') as any, e2 = a.rt.world.kvs.rawGet('ft:gov:v1:policy:_evaluation-selection:0000000002') as any;
    expect(e2.previous).toEqual({ seq: 1, contentHash: e1.contentHash });
    // gates: licence and administrator
    expect(await a.call('ft_selectEvaluationPolicy_v1', { policyId: 'sched-policy', policyVersion: 1, expectedSelection: 2 }, { license: { active: false } })).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    a.transport.script = 'NOT_ADMIN';
    expect(await a.call('ft_selectEvaluationPolicy_v1', { policyId: 'sched-policy', policyVersion: 1, expectedSelection: 2 })).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
  });
  it('a scheduled run is evaluated under the selected authored policy (only its rules, recorded with source and selection); a tampered selected policy falls back to the default WITH the reason', async () => {
    const a = makeAcceptance({ identity: 'ON' });
    await a.call('ft_createPolicyVersion_v1', { policyId: 'sched-policy', expectedVersion: 0, rules: RULES });
    await a.call('ft_selectEvaluationPolicy_v1', { policyId: 'sched-policy', policyVersion: 1, expectedSelection: 0 });
    await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
    await a.rt.pump(); await a.rt.drain();
    const first = pevs(a);
    expect(first.length).toBeGreaterThanOrEqual(1);
    expect(first[0]).toMatchObject({ policyId: 'sched-policy', policyVersion: 1, policySource: 'AUTHORED', policySelectionSeq: 1, policyFallbackReason: null, notEvaluated: 2 });
    expect(first[0].ruleStatuses.map((r: { ruleId: string }) => r.ruleId).sort()).toEqual(['ANY_LOGGED_IN_BROWSE', 'PUBLIC_PROJECT_ACCESS']);
    // tamper: the selected policy version is replaced by a different (valid-looking) body -> hash mismatch -> default policy, reason recorded
    const k = 'ft:gov:v1:policy:sched-policy:0000000001'; const stored = a.rt.world.kvs.rawGet(k) as any;
    a.rt.world.kvs.rawSet(k, { ...stored, contentHash: 'f'.repeat(64) });
    await a.rt.world.advance(25 * 3_600_000);
    await a.rt.pump(); await a.rt.drain();
    const later = pevs(a).filter((p) => p.runId !== first[0].runId);
    expect(later.length).toBeGreaterThanOrEqual(1);
    expect(later[0]).toMatchObject({ policyId: 'firsttry-default-risk', policySource: 'DEFAULT', policyFallbackReason: 'SELECTED_POLICY_MISSING_OR_INVALID', notEvaluated: 6 });
    expect(await a.call('ft_getEvaluationPolicy_v1', {})).toMatchObject({ ok: true, data: { source: 'DEFAULT', fallbackReason: 'SELECTED_POLICY_MISSING_OR_INVALID' } });
  }, 120000);
});
