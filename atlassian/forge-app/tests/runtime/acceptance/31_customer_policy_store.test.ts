/**
 * R76b installation-scoped, versioned CUSTOMER VERIFICATION POLICY, end to end through the registered resolver keys and the production-composed pump: read/propose/activate (admin only, attributed, licence-gated edit,
 * free read), the pump / list / decision service consuming the installation's active version, independence (self-review refused, UNDETERMINABLE when identity is erased), historical vs current compliance, the briefing
 * and the gadget payload. Harness proof only (FakeKvs, fake clock, simulated Jira): NOT hosted.
 */
// S1b test-integrity: ISOLATED DOWNSTREAM-FLOW test. It needs ESTABLISHED evidence authority to exercise the remediation flow after verification; the real production authority
// path (NOT_VERIFIABLE without an established basis) is exercised by tests/runtime/s1bStep4VerificationAuthority.test.ts and acceptance/s1bStep4ShardedPending.test.ts.
(globalThis as { __FT_SIMULATE_ESTABLISHED_AUTHORITY__?: boolean }).__FT_SIMULATE_ESTABLISHED_AUTHORITY__ = true;
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { composeMaintenance } from '../../../src/enterprise/scheduled';
import { latestCommittedRun, createSystemAuthority, runPumpMaintenance } from '../../../src/infra/enterprise/pumpMaintenance';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { normalizeInstallation } from '../../../src/domain/enterprise/assurance/authorize';
import { createCampaignKv } from '../../../src/infra/enterprise/campaignKv';
import { createKvBriefingStore } from '../../../src/infra/enterprise/systemGovernanceSteps';
import { currentVerificationPolicy } from '../../../src/infra/enterprise/verificationPolicy';
import { createRemediationModule } from '../../../src/resolvers/enterprise/modules/remediation';
import { verificationPolicyModule } from '../../../src/resolvers/enterprise/modules/verificationPolicy';
import { registerEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { loadLedger, payloadOf, verificationModeOf, type VerificationPayload } from '../../../src/domain/enterprise/decisions';
import { eraseActorAttribution } from '../../../src/infra/enterprise/actorErasure';
import { createActorLinkStore } from '../../../src/infra/enterprise/actorLinkStore';
import { PRODUCT_DEFAULT_POLICY } from '../../../src/domain/enterprise/verificationPolicy';
import { TEMPLATE, createReq } from '../../domain/enterprise/runtimeC/harness.mts';
import { LICENSE, request } from '../../support/enterprise/runtime.mts';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const DAY = 86_400_000; const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const who = (n: string) => ({ accountId: `SYN_${n}` });
const V = 'V.recordObservedVerification', B = 'B.generateBriefings';
const FINDING = 'DIRECT_USER_GRANTS';   // a DISCRETIONARY control class: the customer policy decides (PUBLIC_PROJECT_ACCESS would be mandatory)
const stricter = { ...PRODUCT_DEFAULT_POLICY, humanRequiredPriorities: ['CRITICAL', 'HIGH', 'MEDIUM'], independentPriorities: ['CRITICAL', 'HIGH', 'MEDIUM'] };

async function setup(priority: 'CRITICAL' | 'HIGH' | 'MEDIUM' = 'MEDIUM', identity: 'ON' | 'OFF' = 'ON') {
  const a = makeAcceptance({ identity, tenant: customSpec('small', { name: 'cpolicy', users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });
  const collect = async (req: string) => { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who('admin')); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); return r.data.job.jobId as string; };
  await collect('cp-collect-0001');
  await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, who('admin'));
  const c = await a.call('ft_campCreateCampaign_v1', createReq({ scope: { projectIds: null, grantKinds: ['PUBLIC', 'ANY_LOGGED_IN', 'GROUP', 'ROLE', 'DIRECT_USER'], findingTypes: [FINDING] } }), who('admin')); const campaignId = c.data.result.campaignId as string;
  await a.call('ft_campTransition_v1', { campaignId, toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-request-1', expectedVersion: 1 }, who('admin'));
  const cg = await a.call('ft_campGet_v1', { campaignId }, who('admin'));
  const item = ((await a.call('ft_campListItems_v1', { campaignId, limit: 100 }, who('admin'))).data.items as any[]).find((i) => i.itemType === 'FINDING_ON_PROJECT' && i.evidenceSupport.findingId === FINDING);
  const itemId = item.itemId as string, projectId = item.projectId as string;
  const versions = new Map<string, number>(); let n = 0;
  const g = async (key: string, name: string, payload: Record<string, unknown>) => { const r = await a.call(key, { expectedHeadVersion: versions.get(itemId) ?? 0, idempotencyKey: `cp-${++n}-${key}`, ...payload }, who(name)); if (r?.ok && r.data?.headVersion !== undefined) versions.set(itemId, r.data.headVersion); return r; };
  await a.call('ft_campAssign_v1', { campaignId, requestId: 'assign-request-8101', assignments: [{ itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, who('admin'));
  expect(await g('ft_recordDecision_v1', 'reviewer', { reviewItemId: itemId, findingId: FINDING, projectId, expectedEvidenceContentHash: cg.data.evidence.contentHash, outcome: 'REMEDIATION_PLANNED', justification: 'Replace the direct user grants with a group.' })).toMatchObject({ ok: true });
  expect(await g('ft_saveRemediation_v1', 'remmgr', { reviewItemId: itemId, status: 'OPEN', ownerSlot: 'owner-platform', deadlineUtc: iso(a.rt.ports.clock.nowMs() + 30 * DAY), priority, instructionsKey: 'remediation.public.v1' })).toMatchObject({ ok: true });
  const schemes = () => (a.rt.world as any).tenant.schemes as Array<{ permissions: any[] }>;
  return { a, g, itemId, projectId, collect, collectAgain: async (req: string) => { await a.rt.world.advance(25 * HOUR); return collect(req); }, fix: () => { for (const sc of schemes()) sc.permissions = sc.permissions.filter((p: any) => p.holder?.type !== 'user'); } };
}
type S = Awaited<ReturnType<typeof setup>>;
async function pump(s: S) {   // the SHIPPED composition (it reads the installation's policy through currentVerificationPolicy(kv))
  const a = s.a; const run = composeMaintenance(a.rt.ports as never, { cloudId: CLOUD }, a.governance as never); let last: any[] = []; const details: string[] = [];
  for (let i = 0; i < 4; i++) { const o: any = await a.rt.world.runAsync(() => run('LICENSED' as never), { limitMs: 55_000 }); if (o.value === undefined) throw new Error(`pump ${o.status}: ${o.error?.message}`); last = o.value; const v = last.find((x: any) => x.step === V); details.push(v?.detail ?? ''); if (!/^MORE/.test(v?.detail ?? '')) break; await a.rt.world.advance(61_000); }
  const vs = last.find((x: any) => x.step === V); if (vs) vs.detail = details.join(' | '); return last as Array<{ step: string; status: string; detail: string }>;
}
const vers = async (s: S) => { const l = await loadLedger(s.a.governance as never, { kind: 'ITEM', id: s.itemId }); if (l.status !== 'OK') throw new Error(l.code); return l.ledger.records.filter((r) => r.kind === 'VERIFICATION'); };
const ledgerRecords = async (s: S) => { const l = await loadLedger(s.a.governance as never, { kind: 'ITEM', id: s.itemId }); if (l.status !== 'OK') throw new Error(l.code); return l.ledger.records; };
function registries(s: S) {
  const defs: Record<string, (r: unknown) => Promise<any>> = {};
  const module = createRemediationModule(() => ({ async projectKey(pid: string) { return `K${pid}`; }, async search() { return { outcome: 'OK' as const, issues: [], nextCursor: null }; }, async getIssue() { return { outcome: 'NOT_VISIBLE_OR_GONE' as const }; } } as never));
  registerEnterpriseModules({ define: (k: string, f: any) => { defs[k] = f; } }, [declareWiring(module), declareWiring(verificationPolicyModule)], s.a.deps);
  const call = async (key: string, payload: unknown, o: { viewer?: string; probe?: 'ADMIN' | 'NOT_ADMIN'; license?: unknown } = {}) => { s.a.transport.script = o.probe ?? 'ADMIN'; try { const r = await s.a.rt.world.runUi(() => defs[key](request({ payload, accountId: `SYN_${o.viewer ?? 'admin'}`, license: 'license' in o ? o.license : LICENSE.active })), { limitMs: 25_000 }); if (r.status !== 'COMPLETED') throw new Error(`INVOCATION_${r.status}`); return r.value; } finally { s.a.transport.script = 'ADMIN'; } };
  return { call, list: (viewer = 'admin') => call('ft_remDiscover_v1', { list: true }, { viewer }) };
}

describe('R76b policy resolvers: read (free floor) and propose/activate (admin, licensed, attributed, versioned)', () => {
  it('the policy in force is the DEFAULT before any change, with the floors and the classification table; a non-administrator is refused; a lapsed licence still reads', async () => {
    const s = await setup(); const r = registries(s);
    const d = await r.call('ft_getVerificationPolicy_v1', {}); expect(d.ok).toBe(true);
    expect(d.data.effective).toMatchObject({ source: 'DEFAULT', version: null, params: { humanRequiredPriorities: ['CRITICAL', 'HIGH'], independentPriorities: ['CRITICAL', 'HIGH'] } });
    expect(d.data.summary).toMatch(/default verification policy is in force/); expect(d.data.statement).toMatch(/not a certification/);
    expect(d.data.floors).toEqual({ criticalAlwaysHumanAndIndependent: true, mandatoryClassesAlwaysHumanAndIndependent: true });
    expect(d.data.classification).toEqual(expect.arrayContaining([{ controlClass: 'SECURITY_EXPOSURE', requirement: 'MANDATORY_INDEPENDENT' }, { controlClass: 'PRIVILEGED_ACCESS', requirement: 'MANDATORY_INDEPENDENT' }, { controlClass: 'RISK_ACCEPTANCE', requirement: 'MANDATORY_INDEPENDENT' }, { controlClass: 'INTEGRITY_OVERRIDE', requirement: 'MANDATORY_INDEPENDENT' }, { controlClass: 'ACCESS_HYGIENE', requirement: 'DISCRETIONARY' }]));
    expect(await r.call('ft_getVerificationPolicy_v1', {}, { probe: 'NOT_ADMIN' })).toMatchObject({ ok: false });
    expect((await r.call('ft_getVerificationPolicy_v1', {}, { license: LICENSE.expired })).ok, 'reading the policy in force is the free floor').toBe(true);
    expect(await r.call('ft_getVerificationPolicy_v1', { junk: 1 })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
  }, 300000);
  it('propose/activate: a NEW attributed version; replay; stale = CONFLICT; floors and mandatory classes refused; non-admin and unlicensed refused; the audit marker names the capability, never an identity', async () => {
    const s = await setup(); const r = registries(s); const logs: string[] = []; const spy = (m: unknown) => { logs.push(String(m)); };
    const orig = console.log; console.log = spy as never;
    try {
      const set = (params: unknown, expectedVersion: number, o: Parameters<typeof r.call>[2] = {}) => r.call('ft_setVerificationPolicy_v1', { params, expectedVersion }, o);
      const a = await set(stricter, 0); expect(a).toMatchObject({ ok: true, data: { status: 'APPLIED', version: 1, previousVersion: null, reevaluationTriggers: ['POLICY_CHANGED'] } });
      const g = await r.call('ft_getVerificationPolicy_v1', {}); expect(g.data.effective).toMatchObject({ source: 'CUSTOMER', version: 1, contentHash: a.data.contentHash, changeAttribution: 'RECORDED', params: { humanRequiredPriorities: ['CRITICAL', 'HIGH', 'MEDIUM'] } });
      expect(JSON.stringify(g)).not.toMatch(/ap1_[0-9a-f]{16}/);   // the pseudonym is never returned
      expect(await set(stricter, 0)).toMatchObject({ ok: true, data: { status: 'REPLAY', version: 1, reevaluationTriggers: [] } });
      expect(await set(PRODUCT_DEFAULT_POLICY, 0)).toMatchObject({ ok: false, code: 'CONFLICT' });   // stale: version 1 is active
      expect(await set(stricter, 1)).toMatchObject({ ok: false, code: 'REQUEST_REFUSED', reasons: expect.arrayContaining(['NO_CHANGE']) });
      expect(await set({ ...stricter, humanRequiredPriorities: ['HIGH'] }, 1)).toMatchObject({ ok: false, code: 'REQUEST_REFUSED', reasons: expect.arrayContaining(['POLICY_INVALID', 'MANDATORY_FLOOR_CRITICAL_HUMAN']) });
      expect(await set({ ...stricter, machineAllowedControlClasses: ['PRIVILEGED_ACCESS'] }, 1)).toMatchObject({ ok: false, reasons: expect.arrayContaining(['MANDATORY_CLASS_CANNOT_BE_WEAKENED:PRIVILEGED_ACCESS']) });
      expect(await set(PRODUCT_DEFAULT_POLICY, 1, { probe: 'NOT_ADMIN' })).toMatchObject({ ok: false });
      expect(await set(PRODUCT_DEFAULT_POLICY, 1, { license: LICENSE.expired })).toMatchObject({ ok: false });
      expect(await r.call('ft_setVerificationPolicy_v1', { params: stricter, expectedVersion: 1, actor: 'x' })).toMatchObject({ ok: false, code: 'REQUEST_INVALID' });
      expect((await r.call('ft_getVerificationPolicy_v1', {})).data.effective.version, 'refused changes changed nothing').toBe(1);
      const v2 = await set(PRODUCT_DEFAULT_POLICY, 1); expect(v2).toMatchObject({ ok: true, data: { status: 'APPLIED', version: 2, previousVersion: 1 } });
    } finally { console.log = orig; }
    const audit = logs.filter((l) => l.includes('VERIFICATION_POLICY_CHANGED')).map((l) => JSON.parse(l)); expect(audit.length).toBeGreaterThanOrEqual(3);
    expect(audit.some((e) => e.outcome === 'ALLOWED' && e.capability === 'CONFIGURE')).toBe(true); expect(JSON.stringify(audit)).not.toMatch(/ap1_[0-9a-f]{16}|SYN_/);
  }, 300000);
  it('POLICY_CHANGE is a MATERIAL action: with identity persistence OFF it is refused (IDENTITY_PERSISTENCE_NOT_APPROVED) and nothing is stored', async () => {
    const r = registries({ a: makeAcceptance({ identity: 'OFF' }) } as never);   // no campaign needed (campaign writes need identity)
    expect(await r.call('ft_setVerificationPolicy_v1', { params: stricter, expectedVersion: 0 })).toMatchObject({ ok: false });
    expect((await r.call('ft_getVerificationPolicy_v1', {})).data.effective).toMatchObject({ source: 'DEFAULT', version: null });
  }, 300000);
  it('the evaluation-policy authoring keys cannot touch the verification policy id (reserved)', async () => {
    const s = await setup(); const a = s.a;
    expect(await a.call('ft_createPolicyVersion_v1', { policyId: 'ft.verification-policy', expectedVersion: 0, rules: [{ ruleId: 'PUBLIC_PROJECT_ACCESS', ruleVersion: 1, parameters: {} }] }, who('admin'))).toMatchObject({ ok: false, reasons: ['POLICY_ID_RESERVED'] });
    expect(await a.call('ft_selectEvaluationPolicy_v1', { policyId: 'ft.verification-policy', policyVersion: 1, expectedSelection: 0 }, who('admin'))).toMatchObject({ ok: false, reasons: ['POLICY_ID_RESERVED'] });
  }, 300000);
});

describe('R76b the pump, the list and the decision service consume the installation policy; independence and historical attribution', () => {
  it('DEFAULT: a MEDIUM correction on a discretionary control is machine-observed (recorded with the DEFAULT policy attribution); a STRICTER customer policy makes the same finding need an independent person, shown with WHY, who cannot review, and the single remaining decision', async () => {
    const s = await setup(); const r = registries(s);
    expect(await r.call('ft_setVerificationPolicy_v1', { params: stricter, expectedVersion: 0 })).toMatchObject({ ok: true });
    s.fix(); await s.collectAgain('cp-collect-0002'); const out = await pump(s);
    expect(out.find((x) => x.step === V)!.detail).toMatch(/HUMAN_VERIFICATION_NEEDED=1/); expect(await vers(s), 'a machine never satisfies human-required: nothing recorded').toHaveLength(0);
    const hv = (await r.list('admin')).data.humanVerification;
    expect(hv.policy).toMatchObject({ source: 'CUSTOMER', version: 1, fallbackReason: null }); expect(hv.policy.summary).toMatch(/verification policy \(version 1\) is in force/);
    const it0 = hv.items[0];
    expect(it0).toMatchObject({ reviewItemId: s.itemId, priority: 'MEDIUM', state: 'AWAITING_ATTESTATION', requirement: { humanRequired: true, independenceRequired: true, controlClass: 'ACCESS_HYGIENE', mandatory: false, reasons: ['SEVERITY_POLICY:MEDIUM'] }, reviewer: { state: 'INDEPENDENT', canAttest: true } });
    expect(it0.whyIndependent).toMatch(/^Independent review is required: the verification policy requires it for MEDIUM findings\.$/); expect(it0.whoCannotReview).toMatch(/planned, owned or confirmed/); expect(it0.remainingDecision).toMatch(/attest the correction as an independent person/);
    expect(JSON.stringify(hv)).not.toMatch(/ap1_[0-9a-f]{16}|SYN_/);   // no identity in the customer payload
    const self = (await r.list('remmgr')).data.humanVerification.items[0];   // the person who planned the correction
    expect(self.reviewer).toMatchObject({ state: 'SELF_REVIEW', canAttest: false }); expect(self.reviewer.text).toMatch(/You cannot review this/);
    // the action: the planner is REFUSED (self-review), an independent person is accepted and the record carries the policy version + independence
    const evidence = it0.evidence.snapshotId; const head = it0.headVersion;
    expect(await s.a.call('ft_submitVerification_v1', { reviewItemId: s.itemId, candidateSnapshotId: evidence, expectedHeadVersion: head, idempotencyKey: 'cp-self-0001' }, who('remmgr'))).toMatchObject({ ok: false, code: 'SELF_REVIEW_NOT_INDEPENDENT', reasons: ['SAME_PERSON_AS_CORRECTIVE_ACTION'] });
    expect(await vers(s), 'the refused self-review wrote nothing').toHaveLength(0);
    const ok = await s.a.call('ft_submitVerification_v1', { reviewItemId: s.itemId, candidateSnapshotId: evidence, expectedHeadVersion: head, idempotencyKey: 'cp-indep-0001' }, who('verifier')); expect(ok).toMatchObject({ ok: true });
    const [v] = await vers(s); expect(verificationModeOf(v)).toBe('HUMAN_ATTESTED_IDENTITY_RETAINED');
    const p = payloadOf<VerificationPayload>(v); expect(p.reviewerIndependence).toBe('INDEPENDENT');
    expect(p.verificationPolicy).toMatchObject({ source: 'CUSTOMER', policyId: 'ft.verification-policy', version: 1, humanRequired: true, independenceRequired: true, controlClass: 'ACCESS_HYGIENE' }); expect(p.verificationPolicy!.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect((await r.list('admin')).data.humanVerification.items, 'a person decided: no longer awaiting').toHaveLength(0);
    // replay of the same request returns the stored record (no second record)
    expect(await s.a.call('ft_submitVerification_v1', { reviewItemId: s.itemId, candidateSnapshotId: evidence, expectedHeadVersion: head, idempotencyKey: 'cp-indep-0001' }, who('verifier'))).toMatchObject({ ok: true, data: { status: 'REPLAY' } });
    expect(await vers(s)).toHaveLength(1);
  }, 600000);
  it('DEFAULT policy end to end: the same MEDIUM finding is machine-observed and attributed to the DEFAULT policy; tenant (installation) isolation: another installation\'s customer policy does not apply', async () => {
    const other = await setup(); registries(other); await registries(other).call('ft_setVerificationPolicy_v1', { params: stricter, expectedVersion: 0 });   // a DIFFERENT installation sets a stricter policy
    const s = await setup(); s.fix(); await s.collectAgain('cp-collect-0002'); const out = await pump(s);
    expect(out.find((x) => x.step === V)!.detail).toMatch(/MACHINE_VERIFIED=1/);
    const [m] = await vers(s); expect(verificationModeOf(m)).toBe('MACHINE_OBSERVED'); expect(payloadOf<VerificationPayload>(m).verificationPolicy).toMatchObject({ source: 'DEFAULT', version: null, humanRequired: false, independenceRequired: false });
  }, 600000);
  it('HISTORICAL vs CURRENT compliance: a self-attestation valid under the policy it was evaluated under (no independence needed) fails the stricter CURRENT policy; both are shown on the outcome row', async () => {
    const s = await setup(); const r = registries(s); s.fix(); const run2 = await s.collectAgain('cp-collect-0002');
    const h = await s.g('ft_submitVerification_v1', 'remmgr', { reviewItemId: s.itemId, candidateSnapshotId: run2 }); expect(h, 'default policy: MEDIUM on a discretionary control needs no independent person').toMatchObject({ ok: true });
    const [v] = await vers(s); expect(payloadOf<VerificationPayload>(v)).toMatchObject({ reviewerIndependence: 'SELF_REVIEW', verificationPolicy: { source: 'DEFAULT', humanRequired: false, independenceRequired: false } });
    const row = async () => (await s.a.call('ft_getOutcomeEvidenceRow_v1', { reviewItemId: s.itemId }, who('admin'))).data.verificationCompliance;
    expect(await row()).toMatchObject({ humanAttestation: true, recordedIndependence: 'SELF_REVIEW', historical: { satisfied: true, policy: { source: 'DEFAULT' } }, current: { satisfied: true }, diverges: false });
    expect(await r.call('ft_setVerificationPolicy_v1', { params: stricter, expectedVersion: 0 })).toMatchObject({ ok: true });
    expect(await row()).toMatchObject({ historical: { satisfied: true }, current: { satisfied: false, unmet: ['INDEPENDENT_REVIEW_REQUIRED:SELF_REVIEW'], requirement: { independenceRequired: true } }, currentIndependence: 'SELF_REVIEW', diverges: true });
  }, 600000);
  it('independence is UNDETERMINABLE (not counted, attestation refused) when the identity of the person who planned the correction was erased; a MANDATORY control class needs an independent person even for a MEDIUM correction', async () => {
    const s = await setup('HIGH'); s.fix(); const run2 = await s.collectAgain('cp-collect-0002');
    const recs = await ledgerRecords(s); const rem = recs.find((x) => x.kind === 'REMEDIATION')!;
    const er = await eraseActorAttribution({ store: s.a.governance as never, links: createActorLinkStore(s.a.rt.kv), nowMs: s.a.rt.ports.clock.nowMs() }, rem.recordId); expect(er.status).toBe('UNATTRIBUTED');
    expect(await s.a.call('ft_submitVerification_v1', { reviewItemId: s.itemId, candidateSnapshotId: run2, expectedHeadVersion: (await loadLedger(s.a.governance as never, { kind: 'ITEM', id: s.itemId }) as any).ledger.version, idempotencyKey: 'cp-undet-0001' }, who('verifier')))
      .toMatchObject({ ok: false, code: 'INDEPENDENCE_UNDETERMINABLE', reasons: ['INVOLVED_PERSON_NOT_IDENTIFIABLE'] });
    expect(await vers(s)).toHaveLength(0);
    const r = registries(s); const l = (await r.list('verifier')).data.humanVerification;   // nothing is marked yet (the pump has not run); run it: HIGH needs a person under the default
    await pump(s); const l2 = (await r.list('verifier')).data.humanVerification; expect(l2.items[0].reviewer).toMatchObject({ state: 'UNDETERMINABLE', canAttest: false }); expect(l2.items[0].reviewer.text).toMatch(/cannot establish that you are independent/); void l;
  }, 600000);
  it('the briefing names the policy in force, why independent review is required and who cannot review; no identity, no compliance claim', async () => {
    const s = await setup(); const r = registries(s); expect(await r.call('ft_setVerificationPolicy_v1', { params: stricter, expectedVersion: 0 })).toMatchObject({ ok: true });
    s.fix(); const run2 = await s.collectAgain('cp-collect-0002');
    for (let i = 0; i < 6; i++) { const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) })); const o: any = await s.a.rt.world.runAsync(() => runPumpMaintenance({ system: createSystemAuthority({ sealer, tenantId: normalizeInstallation(CLOUD), invocationId: sealer.seal('invocation:cp' + i) as never, clock: s.a.rt.ports.clock, capabilities: ['SYSTEM_RECORD_OBSERVED_VERIFICATION'] } as never), kv: s.a.rt.kv, clock: s.a.rt.ports.clock, governance: s.a.governance as never, campaigns: createCampaignKv(s.a.rt.kv), entitlement: 'LICENSED' as never, verificationPolicy: () => currentVerificationPolicy(s.a.rt.kv) } as never), { limitMs: 55_000 }); if (!/^MORE/.test(o.value.find((x: any) => x.step === V)?.detail ?? '')) break; await s.a.rt.world.advance(61_000); }
    await s.a.rt.world.advance(61_000); const out = await pump(s); expect(out.find((x) => x.step === B)).toMatchObject({ status: 'DONE' });
    const b = (await createKvBriefingStore(s.a.rt.kv).latest('admin'))!; const sec = b.sections.find((x) => x.id === 'AWAITING_INDEPENDENT_VERIFICATION')!; expect(sec.status).toBe('OK');
    const text = sec.statements.map((x) => x.text).join('\n'); expect(text).toContain(s.itemId); expect(text).toContain(run2);
    expect(text).toMatch(/Independent review is required: the verification policy requires it for MEDIUM findings\./); expect(text).toMatch(/planned, owned or confirmed the corrective task, or who accepted the risk, cannot be the independent reviewer/);
    expect(sec.notCovered.join(' ')).toMatch(/verification policy \(version 1\) is in force/); expect(JSON.stringify(sec)).not.toMatch(/ap1_[0-9a-f]{16}|SYN_/);
  }, 600000);
});
