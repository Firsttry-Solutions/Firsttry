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

describe('explicit versus default classification and the notice', () => {
  it('a fresh installation is DEFAULT: no notice, nothing to upgrade, a confirmation is refused; the default already holds the new CRITICAL rule', async () => {
    const a = makeAcceptance({ identity: 'ON' });
    const n = await a.call('ft_getPolicyUpgradeNotice_v1', {});
    expect(n).toMatchObject({ ok: true, data: { classification: 'DEFAULT', noticeState: 'NONE', missingRules: [], selected: { source: 'DEFAULT' } } });
    expect((await a.call('ft_getEvaluationPolicy_v1', {})).data.ruleIds).toContain('OPEN_PROJECT_ADMINISTRATION');
    expect(await accept(a)).toMatchObject({ ok: false, code: 'NO_EXPLICIT_SELECTION' });
    expect(await decline(a)).toMatchObject({ ok: false, code: 'NO_EXPLICIT_SELECTION' });
  });
  it('an explicit older selection is EXPLICIT: the notice names exactly the missing check (id, title, CRITICAL, plain-language summary) with both policy versions and digests; reads write nothing', async () => {
    const a = makeAcceptance({ identity: 'ON' }); await explicit(a); const before = snap(a);
    const n = await a.call('ft_getPolicyUpgradeNotice_v1', {});
    expect(n.data).toMatchObject({ classification: 'EXPLICIT', noticeState: 'AVAILABLE', canConfirm: true, selected: { source: 'AUTHORED', policyId: 'cust', version: 1, selectionSeq: 1 }, latest: { contentHash: LATEST_HASH }, customisedRuleIds: ['DIRECT_USER_GRANTS'], droppedRules: [], severityChanges: [] });
    expect(n.data.missingRules).toHaveLength(1);
    expect(n.data.missingRules[0]).toMatchObject({ ruleId: 'OPEN_PROJECT_ADMINISTRATION', severity: 'CRITICAL', title: expect.stringMatching(/administer/i), summary: expect.stringMatching(/Administer Projects/) });
    expect(n.data.summary).toMatch(/lacks 1 security check.*CRITICAL.*Nothing changes until you confirm/);
    const p = await a.call('ft_getPolicyUpgradePreview_v1', {});
    expect(p.data).toMatchObject({ mutated: false, notice: { noticeState: 'AVAILABLE' }, advisory: { label: ADVISORY_LABEL, countedInFormalTotals: false, status: 'NOT_AVAILABLE' } });   // no stored permission evidence here: honest, no collection started
    expect(snap(a)).toEqual(before);
  });
  it('a stored selection that no longer verifies is EXPLICIT_UNRESOLVED: no upgrade is offered and a confirmation is refused', async () => {
    const a = makeAcceptance({ identity: 'ON' }); await explicit(a);
    const k = a.rt.world.kvs.rawKeys(KEY_FAMILIES.POLICY_VERSION.prefix).find((x) => x.includes('cust:'))!; a.rt.world.kvs.rawSet(k, { garbage: true });   // the selected policy version no longer verifies
    expect((await a.call('ft_getPolicyUpgradeNotice_v1', {})).data).toMatchObject({ classification: 'EXPLICIT_UNRESOLVED', noticeState: 'NONE', missingRules: [] });
    expect(await accept(a)).toMatchObject({ ok: false, code: 'SELECTION_NOT_VERIFIED' });
  });
});

describe('confirmation: admin, licence, attribution, compare-and-set, replay, concurrency', () => {
  it('refuses a non-administrator, an unlicensed administrator, identity persistence OFF, unknown fields, malformed values; nothing is written by any refusal', async () => {
    const a = makeAcceptance({ identity: 'ON' }); await explicit(a); const before = snap(a);
    expect(await accept(a, {}, { license: { active: false } })).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED' });
    expect(await accept(a, { actor: 'x' })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await accept(a, { expectedSelection: 0 })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    expect(await accept(a, { offeredPolicyHash: 'zz' })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
    a.transport.script = 'NOT_ADMIN';
    expect(await accept(a)).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
    expect(await decline(a)).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
    expect(await a.call('ft_getPolicyUpgradeNotice_v1', {})).toMatchObject({ ok: false, debugCode: 'NOT_ADMINISTRATOR' });
    expect(snap(a)).toEqual(before);
    const off = makeAcceptance({ identity: 'OFF' });
    expect((await off.call('ft_createPolicyVersion_v1', { policyId: 'cust', expectedVersion: 0, rules: OLD })).ok).toBe(true);
    expect((await off.call('ft_selectEvaluationPolicy_v1', { policyId: 'cust', policyVersion: 1, expectedSelection: 0 })).ok).toBe(true);
    const b4 = snap(off);
    const r = await accept(off);
    expect(r).toMatchObject({ ok: false }); expect(JSON.stringify(r)).toMatch(/IDENTITY_PERSISTENCE_NOT_APPROVED/);
    expect((await off.call('ft_getPolicyUpgradeNotice_v1', {})).data).toMatchObject({ noticeState: 'AVAILABLE', canConfirm: false });   // the notice still shows; the UI says why it cannot be confirmed
    expect(snap(off)).toEqual(b4);
  });
  it('stale selection and stale offer are CONFLICT (nothing written); a good confirmation creates policy version 2 (own parameters kept, new rule added), selects it, records an attributed decision with the exact versions and digests, and reports reassessment honestly', async () => {
    const a = makeAcceptance({ identity: 'ON' }); await explicit(a); const before = snap(a);
    expect(await accept(a, { expectedSelection: 2 })).toMatchObject({ ok: false, code: 'CONFLICT', reasons: ['SELECTION_CHANGED'] });
    expect(await accept(a, { offeredPolicyHash: 'a'.repeat(64) })).toMatchObject({ ok: false, code: 'CONFLICT', reasons: ['OFFER_CHANGED'] });
    expect(snap(a)).toEqual(before);
    const r = await accept(a);
    expect(r, JSON.stringify(r).slice(0, 400)).toMatchObject({ ok: true, data: { status: 'APPLIED', decision: 'ACCEPT', selectionSeq: 2, from: { policyId: 'cust', version: 1 }, policy: { policyId: 'cust', version: 2 }, addedRuleIds: ['OPEN_PROJECT_ADMINISTRATION'], reevaluationTriggers: ['POLICY_CHANGED'], reassessment: { status: 'NOT_AVAILABLE' } } });
    expect(r.data.auditEventIds).toHaveLength(1);
    // the customer policy is now v2: every rule, own parameter kept
    const cur = (await a.call('ft_getEvaluationPolicy_v1', {})).data;
    expect(cur).toMatchObject({ source: 'AUTHORED', policyId: 'cust', policyVersion: 2, selectionSeq: 2 }); expect(cur.ruleIds).toEqual([...RISK_RULE_IDS]);
    const v2 = a.rt.world.kvs.rawKeys(KEY_FAMILIES.POLICY_VERSION.prefix).map((k) => a.rt.world.kvs.rawGet(k) as any).find((v) => v.policyId === 'cust' && v.version === 2);
    expect(v2.rules.find((x: any) => x.ruleId === 'DIRECT_USER_GRANTS').parameters).toEqual({ minDirectGrants: 4 }); expect(v2.previous.version).toBe(1);
    // historic records byte-identical (selection 1, policy v1, ...)
    const after = snap(a); for (const k of Object.keys(before)) expect(after[k], k).toBe(before[k]);
    // the attributed decision record: exact versions and digests, a person's pseudonym, and its erasable link
    const rec = a.rt.world.kvs.rawKeys(KEY_FAMILIES.POLICY_EVAL.prefix).map((k) => a.rt.world.kvs.rawGet(k) as any).find((x) => x.payload?.event === 'POLICY_UPGRADE_DECISION');
    expect(rec.actor.kind).toBe('PSEUDONYM');
    expect(rec.payload).toMatchObject({ decision: 'ACCEPT', fromPolicy: { policyId: 'cust', version: 1 }, offeredPolicy: { contentHash: LATEST_HASH }, targetPolicy: { version: 2, contentHash: cur.policyContentHash }, resultingSelectionSeq: 2 });
    expect(a.rt.world.kvs.rawKeys(KEY_FAMILIES.ACTOR_LINK.prefix).length).toBe(1);
    // after acceptance there is no notice; a replay of the same confirmation is REPLAY and writes nothing
    expect((await a.call('ft_getPolicyUpgradeNotice_v1', {})).data).toMatchObject({ noticeState: 'NONE', missingRules: [] });
    const again = snap(a);
    expect(await accept(a)).toMatchObject({ ok: true, data: { status: 'REPLAY', selectionSeq: 2 } });
    expect(snap(a)).toEqual(again);
  });
  it('concurrent confirmations: one outcome, one selection entry, one decision record', async () => {
    const a = makeAcceptance({ identity: 'ON' }); await explicit(a);
    const rs = await Promise.all([accept(a), accept(a, {}, { accountId: 'SYN_admin_0002' })]);
    const ok = rs.filter((r) => r.ok === true); expect(ok.length).toBeGreaterThanOrEqual(1); expect(rs.filter((r) => r.ok === false).every((r) => ['CONFLICT', 'ACTOR_LINK_WRITE_FAILED'].includes(r.code))).toBe(true);
    expect(await accept(a, {}, { accountId: 'SYN_admin_0002' })).toMatchObject({ ok: true, data: { status: 'REPLAY', selectionSeq: 2 } });   // a retry by the other administrator completes as a replay
    expect(a.rt.world.kvs.rawKeys(KEY_FAMILIES.POLICY_VERSION.prefix).filter((k) => k.includes('_evaluation-selection')).length).toBe(2);
    expect(a.rt.world.kvs.rawKeys(KEY_FAMILIES.POLICY_EVAL.prefix).map((k) => a.rt.world.kvs.rawGet(k) as any).filter((x) => x.payload?.event === 'POLICY_UPGRADE_DECISION').length).toBe(1);
  });
});

describe('decline persists; re-notifies only for a newer offer or a different selection', () => {
  it('decline is recorded (policy versions and digests), the notice stops, a repeat is REPLAY, and a different selection brings the notice back', async () => {
    const a = makeAcceptance({ identity: 'ON' }); await explicit(a);
    const d = await decline(a);
    expect(d).toMatchObject({ ok: true, data: { status: 'APPLIED', decision: 'DECLINE', policy: null, from: { version: 1 }, addedRuleIds: ['OPEN_PROJECT_ADMINISTRATION'] } });
    const rec = a.rt.world.kvs.rawKeys(KEY_FAMILIES.POLICY_EVAL.prefix).map((k) => a.rt.world.kvs.rawGet(k) as any).find((x) => x.payload?.event === 'POLICY_UPGRADE_DECISION');
    expect(rec.payload).toMatchObject({ decision: 'DECLINE', offeredPolicy: { contentHash: LATEST_HASH }, fromPolicy: { version: 1 }, targetPolicy: null });
    expect((await a.call('ft_getPolicyUpgradeNotice_v1', {})).data).toMatchObject({ noticeState: 'DECLINED', declinedAtUtc: expect.any(String), classification: 'EXPLICIT' });
    const s = snap(a); expect(await decline(a)).toMatchObject({ ok: true, data: { status: 'REPLAY' } }); expect(snap(a)).toEqual(s);
    expect((await a.call('ft_getEvaluationPolicy_v1', {})).data).toMatchObject({ policyVersion: 1, selectionSeq: 1 });   // a decline changes nothing
    // a new explicit selection (another version) is a different decision subject: the notice returns
    expect((await a.call('ft_createPolicyVersion_v1', { policyId: 'cust', expectedVersion: 1, rules: [OLD[0]] })).ok).toBe(true);
    expect((await a.call('ft_selectEvaluationPolicy_v1', { policyId: 'cust', policyVersion: 2, expectedSelection: 1 })).ok).toBe(true);
    expect((await a.call('ft_getPolicyUpgradeNotice_v1', {})).data).toMatchObject({ noticeState: 'AVAILABLE' });
  });
  it('a NEWER offered policy (different digest) re-notifies even after a decline of the old offer; after a decline, accepting the old offer is refused as OFFER_CHANGED once the offer moved', async () => {
    const a = makeAcceptance({ identity: 'ON' }); await explicit(a);
    expect((await decline(a)).ok).toBe(true);
    const kv = a.deps.kv;
    const newer = createRiskPolicy({ policyId: 'firsttry-default-risk', createdAtUtc: '2026-12-01T00:00:00.000Z', parameters: { DIRECT_USER_GRANTS: { minDirectGrants: 9 } } }, null).value!;
    const sub = createRiskPolicy({ policyId: 'firsttry-default-risk', createdAtUtc: '2026-12-01T00:00:00.000Z' }, null).value!;
    expect(newer.contentHash).not.toBe(sub.contentHash);
    // a build whose latest policy lacks a rule the customer's version holds: a NEW offer (different digest), so the old decline does not apply
    const smaller = (await import('../../../src/domain/enterprise/policyVersion')).createPolicyVersion({ policyId: 'firsttry-default-risk', createdAtUtc: '2026-12-01T00:00:00.000Z', rules: [{ ruleId: 'PUBLIC_PROJECT_ACCESS', ruleVersion: 1, parameters: {} }, { ruleId: 'OPEN_PROJECT_ADMINISTRATION', ruleVersion: 1, parameters: {} }] }, null).value!;
    expect((await readUpgradeState(kv, smaller)).notice).toBe('AVAILABLE');
    expect((await readUpgradeState(kv)).notice).toBe('DECLINED');
    const r = await decideUpgrade({ kv, nowIso: '2026-12-08T10:00:00.000Z', decision: 'ACCEPT', expectedSelection: 1, offeredPolicyHash: LATEST_HASH, actor: NO_ACTOR, bindActor: async () => {}, latest: smaller });
    expect(r).toMatchObject({ status: 'CONFLICT', reasons: ['OFFER_CHANGED'] });
  });
});

describe('advisory (shadow) evaluation and reassessment from stored evidence', () => {
  const T0 = '2026-12-06T10:00:00.000Z';
  const PROJ = [{ id: '200', key: 'AA', perm: [{ permission: 'ADMINISTER_PROJECTS', holder: { type: 'anyone' } }] }, { id: '203', key: 'GA', perm: [{ permission: 'ADMINISTER_PROJECTS', holder: { type: 'group', group: { name: 'admins' } } }] }];
  const ALL = Object.fromEntries(COVERAGE_DATASETS.map((d) => [d, { state: 'COMPLETE', freshness: 'FRESH', readAtUtc: T0 }])) as any;
  const descriptor = () => {
    const acc = PROJ.map((p) => buildProjectAccess({ key: p.key, name: p.key, style: 'classic' }, { id: '1', name: 's', permissions: p.perm as any }, new Map()));
    const r = buildComparableSubset({ inventory: PROJ.map((p) => ({ id: p.id, key: p.key, name: p.key, style: 'classic' })), access: acc.map((x, i) => ({ projectId: PROJ[i].id, browse: x.browse as any, administer: x.administer as any })), adminGroups: [], totals: { accounts: 1, globalAdmins: 1, accountsByType: { atlassian: 1 } } });
    if (!r.ok) throw new Error((r.errors ?? []).join());
    const states = Object.fromEntries(COVERAGE_DATASETS.map((d) => [d, 'COMPLETE']));
    const d = buildDescriptor({ ref: { snapshotId: 'snap-adv-1', contentHash: comparableSubsetHash(r.value), hashKind: 'CONTENT_HASH', evidenceSchemaVersion: 'ecl.snapshot@2', collectionContext: 'ADMIN_INITIATED', collectedAtUtc: T0, coverage: { legacy: false, overall: 'COMPLETE', datasets: states, projectsBasis: 'APP_LISTING_COMPARED_WITH_ADMINISTRATOR_LISTING_BY_PROJECT_ID', historyTruncated: false, projectIdentityPresent: true } } as any, datasets: ALL, subset: r.value });
    if (!d.ok) throw new Error((d.errors ?? []).join()); return d.value;
  };
  const load = async () => ({ runId: 'run-adv-1', descriptor: descriptor() });
  it('projects the missing CRITICAL rule onto stored evidence, labelled and separate: formal evaluation of the selected policy has no such finding; nothing is written', async () => {
    const a = makeAcceptance({ identity: 'ON' }); await explicit(a); const before = snap(a);
    const st = await readUpgradeState(a.deps.kv);
    const adv = await shadowEvaluate(a.deps.kv, st, '2026-12-08T10:00:00.000Z', { loadDescriptor: load });
    expect(adv).toMatchObject({ status: 'EVALUATED', label: ADVISORY_LABEL, countedInFormalTotals: false, enteringCampaignsOrEscalation: false, historicEvaluationsRewritten: false, findingsTotal: 1, findingsBySeverity: { CRITICAL: 1 }, evidence: { runId: 'run-adv-1', snapshotId: 'snap-adv-1' } });
    expect(adv.findings[0]).toMatchObject({ ruleId: 'OPEN_PROJECT_ADMINISTRATION', severity: 'CRITICAL', projectId: '200', keyLabel: 'AA' }); expect(adv.rules.map((r) => r.ruleId)).toEqual(['OPEN_PROJECT_ADMINISTRATION']);
    // the formal evaluation under the SELECTED policy never contains it (so no formal total, campaign or escalation can)
    const { assessRisks, assessmentOf } = await import('../../../src/domain/enterprise/policy/riskRules');
    const formal = assessRisks(st.resolved.policy, assessmentOf(descriptor()));
    expect(formal.findings.some((f) => f.ruleId === 'OPEN_PROJECT_ADMINISTRATION')).toBe(false); expect(formal.findings.some((f) => f.severity === 'CRITICAL')).toBe(false);
    expect(snap(a)).toEqual(before);
    const pv = await previewView(a.deps.kv, '2026-12-08T10:00:00.000Z', { loadDescriptor: load }); expect(pv.mutated).toBe(false); expect(snap(a)).toEqual(before);
    expect(await shadowEvaluate(a.deps.kv, st, 'x', { loadDescriptor: load, enabled: false })).toMatchObject({ status: 'DISABLED', findings: [] });
    expect(await shadowEvaluate(a.deps.kv, st, 'x', { loadDescriptor: async () => { throw new Error('boom'); } })).toMatchObject({ status: 'NOT_AVAILABLE', reason: 'EVIDENCE_UNREADABLE' });
  });
  it('after acceptance the stored evidence is re-evaluated as a NEW record (event POLICY_REEVALUATION, policy id/version/digest, selection); historic POLICY_EVAL records are byte-identical; a repeat is REPLAY', async () => {
    const a = makeAcceptance({ identity: 'ON' }); await explicit(a);
    // an existing historic evaluation record (as the scheduled path writes)
    const { createGovernanceRecord } = await import('../../../src/domain/enterprise/governanceRecord');
    const hist = createGovernanceRecord({ kind: 'POLICY_EVAL', idempotencyKey: 'policy_eval:run:hist-1', createdAtUtc: T0, actor: NO_ACTOR, payload: { event: 'POLICY_EVALUATION', runId: 'hist-1', policyId: 'cust', policyVersion: 1 } as never });
    if (!hist.ok) throw new Error('h'); const { recordKey } = await import('../../../src/domain/enterprise/storageKeys'); await a.deps.kv.set(recordKey('POLICY_EVAL', hist.value.recordId), hist.value);
    const before = snap(a);
    const r = await decideUpgrade({ kv: a.deps.kv, nowIso: '2026-12-08T10:00:00.000Z', decision: 'ACCEPT', expectedSelection: 1, offeredPolicyHash: LATEST_HASH, actor: NO_ACTOR, bindActor: async () => {}, advisory: { loadDescriptor: load } });
    if ('code' in r) throw new Error(r.code); expect(r.status).toBe('APPLIED');
    expect(r.reassessment).toMatchObject({ status: 'RECORDED', findings: 2, findingsBySeverity: { CRITICAL: 1, INFO: 1 }, runId: 'run-adv-1' });
    const after = snap(a); for (const k of Object.keys(before)) expect(after[k], k).toBe(before[k]);
    const re = a.rt.world.kvs.rawKeys(KEY_FAMILIES.POLICY_EVAL.prefix).map((k) => a.rt.world.kvs.rawGet(k) as any).find((x) => x.payload?.event === 'POLICY_REEVALUATION');
    expect(re.payload).toMatchObject({ policyId: 'cust', policyVersion: 2, policyHash: r.policy!.contentHash, policySelectionSeq: 2, replacesHistoricEvaluations: false, findings: 2 });
    const sel = (await a.call('ft_getEvaluationPolicy_v1', {})).data;
    const { resolveEvaluationPolicy, readCurrentSelection } = await import('../../../src/infra/enterprise/evaluationPolicy');
    const cur = await readCurrentSelection(a.deps.kv); const res = await resolveEvaluationPolicy(a.deps.kv);
    if (cur.status !== 'OK') throw new Error('sel');
    expect(await reassess(a.deps.kv, '2026-12-08T11:00:00.000Z', res.policy, cur.selection, { loadDescriptor: load })).toMatchObject({ status: 'REPLAY' }); expect(sel.policyVersion).toBe(2);
  });
});

describe('scheduled path attribution and tenant isolation', () => {
  it('a scheduled evaluation records the policy id, version AND digest; after the upgrade the next collection is evaluated under the new version, the old record unchanged', async () => {
    const a = makeAcceptance({ identity: 'ON' }); const who = { accountId: 'SYN_admin' }; await explicit(a, who);
    expect((await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who)).ok).toBe(true);
    await a.rt.pump(); await a.rt.drain();
    const pev = () => a.rt.world.kvs.rawKeys(KEY_FAMILIES.POLICY_EVAL.prefix).map((k) => [k, JSON.stringify(a.rt.world.kvs.rawGet(k))] as const).filter(([, v]) => JSON.parse(v).payload?.event === 'POLICY_EVALUATION');
    const first = pev(); expect(first.length).toBeGreaterThanOrEqual(1);
    const p1 = JSON.parse(first[0][1]).payload; const v1hash = a.rt.world.kvs.rawKeys(KEY_FAMILIES.POLICY_VERSION.prefix).map((k) => a.rt.world.kvs.rawGet(k) as any).find((v) => v.policyId === 'cust' && v.version === 1).contentHash;
    expect(p1).toMatchObject({ policyId: 'cust', policyVersion: 1, policyHash: v1hash });
    expect((await accept(a, {}, who)).ok).toBe(true);
    for (const [k, v] of first) expect(JSON.stringify(a.rt.world.kvs.rawGet(k))).toBe(v);   // byte-identical
    await a.rt.world.advance(25 * 3_600_000); await a.rt.pump(); await a.rt.drain();
    const next = pev().map(([, v]) => JSON.parse(v).payload).find((p: any) => p.policyVersion === 2);
    expect(next).toMatchObject({ policyId: 'cust', policyVersion: 2, policySelectionSeq: 2 }); expect(next.policyHash).toMatch(/^[0-9a-f]{64}$/); expect(next.policyHash).not.toBe(v1hash);
  }, 300000);
  it('one installation cannot read or alter another: a decline in A leaves B AVAILABLE; B has its own storage', async () => {
    const a = makeAcceptance({ identity: 'ON' }), b = makeAcceptance({ identity: 'ON' }); await explicit(a); await explicit(b);
    expect((await decline(a)).ok).toBe(true);
    expect((await a.call('ft_getPolicyUpgradeNotice_v1', {})).data.noticeState).toBe('DECLINED');
    expect((await b.call('ft_getPolicyUpgradeNotice_v1', {})).data.noticeState).toBe('AVAILABLE');
    expect(b.rt.world.kvs.rawKeys(KEY_FAMILIES.POLICY_EVAL.prefix).map((k) => b.rt.world.kvs.rawGet(k) as any).some((x) => x.payload?.event === 'POLICY_UPGRADE_DECISION')).toBe(false);
  });
});
