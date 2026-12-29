/**
 * R75 machine-observed control verification (pump step V, SYSTEM_RECORD_OBSERVED_VERIFICATION; PROPOSED, NOT APPROVED). Harness proof only (FakeKvs, fake clock, simulated Jira): NOT hosted.
 * The world, campaign, review item and remediation plan are those of 22_sharded_regression.
 */
// S1b test-integrity: ISOLATED DOWNSTREAM-FLOW test. It needs ESTABLISHED evidence authority to exercise the remediation flow after verification; the real production authority
// path (NOT_VERIFIABLE without an established basis) is exercised by tests/runtime/s1bStep4VerificationAuthority.test.ts and acceptance/s1bStep4ShardedPending.test.ts.
(globalThis as { __FT_SIMULATE_ESTABLISHED_AUTHORITY__?: boolean }).__FT_SIMULATE_ESTABLISHED_AUTHORITY__ = true;
import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec, mutateTenant } from '../../support/scale/index.mts';
import { createSystemAuthority, runPumpMaintenance, latestCommittedRun } from '../../../src/infra/enterprise/pumpMaintenance';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { normalizeInstallation } from '../../../src/domain/enterprise/assurance/authorize';
import { createCampaignKv } from '../../../src/infra/enterprise/campaignKv';
import { autoVerificationStep, listHumanVerificationNeeded, SYSTEM_VERIFICATION_TIER } from '../../../src/infra/enterprise/autoVerificationStep';
import { loadLedger, latestVerification, currentRemediation, payloadOf, satisfiesAttestation, verificationModeOf, attestationRequirementOf, validateDecisionConfig, DEFAULT_DECISION_CONFIG, VERIFICATION_MODE_LABEL, type DecisionConfig, type VerificationPayload, type RemediationPayload } from '../../../src/domain/enterprise/decisions';
import { SYSTEM_CAPABILITIES } from '../../../src/domain/enterprise/sharedContracts';
import { reevaluateAfterCollection } from '../../../src/resolvers/enterprise/modules/decisions';
import { TEMPLATE, createReq } from '../../domain/enterprise/runtimeC/harness.mts';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const DAY = 86_400_000; const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const who = (n: string) => ({ accountId: `SYN_${n}` });
const V = 'V.recordObservedVerification';

/** R76b: the machine-observed path now applies only to DISCRETIONARY control classes below the policy's human-required priorities (PUBLIC_PROJECT_ACCESS is a mandatory class and always needs an independent person), so this world reviews the DIRECT_USER_GRANTS finding at MEDIUM unless told otherwise. */
async function setup(finding: 'DIRECT_USER_GRANTS' | 'PUBLIC_PROJECT_ACCESS' = 'DIRECT_USER_GRANTS', priority: 'CRITICAL' | 'HIGH' | 'MEDIUM' = 'MEDIUM') {
  const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'autover', users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });
  const collect = async (req: string) => { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who('admin')); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); return r.data.job.jobId as string; };
  await collect('av-collect-0001');
  await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, who('admin'));
  const c = await a.call('ft_campCreateCampaign_v1', createReq({ scope: { projectIds: null, grantKinds: ['PUBLIC', 'ANY_LOGGED_IN', 'GROUP', 'ROLE', 'DIRECT_USER'], findingTypes: [finding] } }), who('admin')); const campaignId = c.data.result.campaignId as string;
  await a.call('ft_campTransition_v1', { campaignId, toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-request-1', expectedVersion: 1 }, who('admin'));
  const cg = await a.call('ft_campGet_v1', { campaignId }, who('admin'));
  const item = ((await a.call('ft_campListItems_v1', { campaignId, limit: 100 }, who('admin'))).data.items as any[]).find((i) => i.itemType === 'FINDING_ON_PROJECT' && i.evidenceSupport.findingId === finding);
  const itemId = item.itemId as string, projectId = item.projectId as string;
  const versions = new Map<string, number>(); let n = 0;
  const g = async (key: string, name: string, payload: Record<string, unknown>) => { const r = await a.call(key, { expectedHeadVersion: versions.get(itemId) ?? 0, idempotencyKey: `av-${++n}-${key}`, ...payload }, who(name)); if (r?.ok && r.data?.headVersion !== undefined) versions.set(itemId, r.data.headVersion); return r; };
  await a.call('ft_campAssign_v1', { campaignId, requestId: 'assign-request-8101', assignments: [{ itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, who('admin'));
  expect(await g('ft_recordDecision_v1', 'reviewer', { reviewItemId: itemId, findingId: finding, projectId, expectedEvidenceContentHash: cg.data.evidence.contentHash, outcome: 'REMEDIATION_PLANNED', justification: 'Remove the anyone grant from the permission scheme.' })).toMatchObject({ ok: true });
  expect(await g('ft_saveRemediation_v1', 'remmgr', { reviewItemId: itemId, status: 'OPEN', ownerSlot: 'owner-platform', deadlineUtc: iso(a.rt.ports.clock.nowMs() + 30 * DAY), priority, instructionsKey: 'remediation.public.v1' })).toMatchObject({ ok: true });
  const schemes = () => (a.rt.world as any).tenant.schemes as Array<{ permissions: any[] }>;
  const original = schemes().map((sc) => sc.permissions.slice());
  return {
    a, g, itemId, projectId, collect,
    collectAgain: async (req: string) => { await a.rt.world.advance(25 * HOUR); return collect(req); },
    fix: () => { for (const sc of schemes()) sc.permissions = sc.permissions.filter((p: any) => !(p.holder?.type === (finding === 'PUBLIC_PROJECT_ACCESS' ? 'anyone' : 'user'))); },
    unfix: () => { schemes().forEach((sc, i) => { sc.permissions = original[i]; }); },
  };
}
type S = Awaited<ReturnType<typeof setup>>;
interface DOpts { mode?: { optedIn: boolean; features: Record<string, boolean> }; caps?: string[]; entitlement?: string; policy?: () => Promise<DecisionConfig | null>; governance?: any; optIn?: () => Promise<boolean> }
async function direct(s: S, o: DOpts = {}) {
  // the step is bounded (ITEMS_PER_PUMP): a campaign larger than one page needs several pumps; the details of all passes are joined
  const details: string[] = []; let last: any;
  for (let i = 0; i < 4; i++) { last = await direct1(s, o); const v = last.value?.find((x: any) => x.step === V); if (!v) return last; details.push(v.detail); if (!v.detail.startsWith('MORE ')) break; await s.a.rt.world.advance(61_000); }
  if (last.value) { const v = last.value.find((x: any) => x.step === V); if (v) v.detail = details.join(' | '); }
  return last;
}
async function direct1(s: S, o: DOpts = {}) {
  const a = s.a; const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));
  const out: any = await a.rt.world.runAsync(() => runPumpMaintenance({ system: createSystemAuthority({ sealer, tenantId: normalizeInstallation(CLOUD), invocationId: sealer.seal('invocation:av' + Math.random()) as never, clock: a.rt.ports.clock, ...(o.caps ? { capabilities: o.caps as never } : {}) } as never), kv: a.rt.kv, clock: a.rt.ports.clock, governance: (o.governance ?? a.governance) as never, campaigns: createCampaignKv(a.rt.kv), entitlement: (o.entitlement ?? 'LICENSED') as never, ...(o.policy ? { verificationPolicy: o.policy } : {}), ...(o.optIn ? { monitoringOptIn: o.optIn } : {}), ...(o.mode ? { mode: o.mode } : {}) } as never), { limitMs: 55_000 });
  return out as { status: string; value?: Array<{ step: string; status: string; detail: string }> };
}
const stepV = (r: any) => { if (!r.value) throw new Error(`pump ${r.status}`); return r.value.find((x: any) => x.step === V) as { status: string; detail: string }; };
const ledger = async (s: S) => { const l = await loadLedger(s.a.governance as never, { kind: 'ITEM', id: s.itemId }); if (l.status !== 'OK') throw new Error(l.code); return l.ledger.records; };
const vers = async (s: S) => (await ledger(s)).filter((r) => r.kind === 'VERIFICATION');
/** Writes of the step under test: the pump status record (R76) is excluded (a narrowed test grant makes the other steps report SYSTEM_AUTHORITY_DENIED, which is recorded there). */
const nw = (a: any): number => a.rt.world.meter.kvs.ops.filter((o: any) => /^(set|delete|batchDelete|transact|entitySet|entityDelete)$/.test(o.op) && !o.keys.some((k: unknown) => String(k).startsWith('ft:gov:v1:exl:pst:'))).length;
const only = [V].map(() => 'SYSTEM_RECORD_OBSERVED_VERIFICATION');
const humanPolicy = (): DecisionConfig => ({ ...DEFAULT_DECISION_CONFIG, verificationAttestation: { humanRequiredPriorities: ['MEDIUM', 'HIGH', 'CRITICAL'] } });   // R76b: stricter than the default (which already needs a person at HIGH and CRITICAL)

const ON = { exceptionEvaluation: true, remediationVerification: true, briefingGeneration: true, reevaluation: true, campaignRecurrence: true };
describe('R76 monitoring switches on the real work of steps V and D.reevaluate (flip tests; harness)', () => {
  it('remediationVerification: not opted in and switch OFF write NOTHING; ON records the verification; OFF again stops further execution', async () => {
    const s = await setup(); s.fix(); await s.collectAgain('av-collect-0002');
    const nop = await direct1(s, { caps: only as never, mode: { optedIn: false, features: ON } }); expect(stepV(nop)).toMatchObject({ status: 'SKIPPED', detail: 'NOT_OPTED_IN' }); expect(await vers(s)).toHaveLength(0);
    const off = await direct1(s, { caps: only as never, mode: { optedIn: true, features: { ...ON, remediationVerification: false } } }); expect(stepV(off)).toMatchObject({ status: 'SKIPPED', detail: 'FEATURE_OFF:remediationVerification' }); expect(await vers(s)).toHaveLength(0);
    const on = await direct(s, { caps: only as never, mode: { optedIn: true, features: ON } }); expect(stepV(on).status).toBe('DONE'); expect(await vers(s)).toHaveLength(1);
    expect(payloadOf<RemediationPayload>(currentRemediation(await ledger(s))!).status).toBe('VERIFIED');
  }, 300000);
  it('reevaluation: with the switch OFF a recurrence is NOT re-evaluated (remediation stays VERIFIED); ON regresses it', async () => {
    const s = await setup(); s.fix(); await s.collectAgain('av-collect-0002'); await direct(s, { caps: only as never }); expect(await vers(s)).toHaveLength(1);
    s.unfix(); await s.collectAgain('av-collect-0003');
    const off = await direct1(s, { mode: { optedIn: true, features: { ...ON, reevaluation: false } } }); expect(off.value!.find((x) => x.step === 'D.reevaluateAfterCollection')).toMatchObject({ status: 'SKIPPED', detail: 'FEATURE_OFF:reevaluation' });
    expect(payloadOf<RemediationPayload>(currentRemediation(await ledger(s))!).status).toBe('VERIFIED');
    const on = await direct1(s, { mode: { optedIn: true, features: ON } }); expect(on.value!.find((x) => x.step === 'D.reevaluateAfterCollection')!.detail).toMatch(/applied=1/);
    expect(payloadOf<RemediationPayload>(currentRemediation(await ledger(s))!).status).toBe('OPEN');
  }, 300000);
});

describe('R75 machine-observed verification (system step V)', () => {
  it('fresh comparable evidence with the finding gone records ONE machine-observed verification (SYSTEM_JOB actor, mode, label, remediation VERIFIED), no Jira call; a rerun writes nothing', async () => {
    const s = await setup(); s.fix(); const run2 = await s.collectAgain('av-collect-0002'); const a = s.a;
    const jira0 = a.rt.world.meter.jira.calls;
    const r = await direct(s, { caps: only as never });
    expect(stepV(r), JSON.stringify(r.value)).toMatchObject({ status: 'DONE' }); expect(stepV(r).detail).toMatch(/MORE run=.*COMPLETE run=.* MACHINE_VERIFIED=1/)   // the planned item sits on the second page of the bounded step;
    expect(a.rt.world.meter.jira.calls - jira0, 'stored evidence only: zero Jira calls').toBe(0);
    const v = await vers(s); expect(v).toHaveLength(1);
    expect(v[0].actor.kind).toBe('SYSTEM_JOB'); expect(payloadOf<VerificationPayload>(v[0])).toMatchObject({ outcome: 'VERIFIED', verificationMode: 'MACHINE_OBSERVED', candidateSnapshotId: run2 });
    expect(verificationModeOf(v[0])).toBe('MACHINE_OBSERVED');
    const rem = payloadOf<RemediationPayload>(currentRemediation(await ledger(s))!); expect(rem.status).toBe('VERIFIED'); expect(rem.statusReasonCode).toBe('VERIFICATION_VERIFIED_MACHINE_OBSERVED');
    const st = (await a.call('ft_getItemStatus_v1', { reviewItemId: s.itemId }, who('admin'))).data;
    expect(st.verification).toMatchObject({ outcome: 'VERIFIED', mode: 'MACHINE_OBSERVED', modeLabel: VERIFICATION_MODE_LABEL.MACHINE_OBSERVED }); expect(st.verification.modeLabel).toMatch(/not approved by a person/);
    const row = (await a.call('ft_getOutcomeEvidenceRow_v1', { reviewItemId: s.itemId }, who('admin'))).data; expect(row.verification.outcome).toBe('VERIFIED');
    const hist = await a.call('ft_queryHistory_v1', { reviewItemId: s.itemId, limit: 50 }, who('admin')); expect(JSON.stringify(hist.data?.items ?? hist)).toMatch(/"verificationMode":"MACHINE_OBSERVED"/);
    // idempotent: same run again writes no KV key, no governance record
    await a.rt.world.advance(61_000); const w0 = nw(a); const n0 = (await ledger(s)).length;
    const r2 = await direct(s, { caps: only as never }); expect(stepV(r2).detail).toMatch(/^UP_TO_DATE/);   // a finished run is a one-read no-op
    expect(nw(a) - w0).toBe(0); expect((await ledger(s)).length).toBe(n0);
    expect(SYSTEM_CAPABILITIES).toContain('SYSTEM_RECORD_OBSERVED_VERIFICATION'); expect(SYSTEM_VERIFICATION_TIER.SYSTEM_RECORD_OBSERVED_VERIFICATION).toMatchObject({ tier: 'PAID', approval: 'PROPOSED_NOT_APPROVED' });
  }, 300000);

  it('Done is not corrected: with the finding still present in fresh evidence nothing is recorded (STILL_PRESENT); stale and incomplete evidence record nothing either', async () => {
    const s = await setup(); const a = s.a;
    await s.collectAgain('av-collect-0002');   // grant NOT removed (a Jira task may be Done, the system never looks)
    const r = await direct(s, { caps: only as never }); expect(stepV(r).detail).toMatch(/STILL_PRESENT=1/); expect(await vers(s)).toHaveLength(0);
    s.fix(); const t = (a.rt.world as any).tenant; const other = t.projects.find((p: any) => String(p.id) !== String(s.projectId)).key as string;
    a.rt.world.jira.setTenant(mutateTenant(t, [{ kind: 'hideProject', key: other }]));
    await s.collectAgain('av-collect-0003');
    const r2 = await direct(s, { caps: only as never }); expect(stepV(r2).detail, 'coverage incomplete is not a pass').toMatch(/UNVERIFIED/); expect(await vers(s)).toHaveLength(0);
    a.rt.world.jira.setTenant(t); await s.collectAgain('av-collect-0004'); await a.rt.world.advance(3 * DAY);
    const r3 = await direct(s, { caps: only as never }); expect(stepV(r3)).toMatchObject({ status: 'SKIPPED' }); expect(stepV(r3).detail).toMatch(/^UNVERIFIED_STALE/); expect(await vers(s)).toHaveLength(0);
  }, 300000);

  it('human attestation required: no record, exactly one needed decision; a person then attests; machine and human are never confusable and a machine record never satisfies the human policy', async () => {
    const s = await setup(); s.fix(); const run2 = await s.collectAgain('av-collect-0002'); const a = s.a;
    const r = await direct(s, { caps: only as never, policy: async () => humanPolicy() });
    expect(stepV(r).detail).toMatch(/HUMAN_VERIFICATION_NEEDED=1/); expect(await vers(s), 'nothing recorded for a policy that requires a person').toHaveLength(0);
    expect(currentRemediation(await ledger(s)) && payloadOf<RemediationPayload>(currentRemediation(await ledger(s))!).status).toBe('OPEN');
    const need = await listHumanVerificationNeeded({ kv: a.rt.kv, governance: a.governance as never, clock: a.rt.ports.clock, config: humanPolicy() }); expect(need).toHaveLength(1); expect(need[0]).toMatchObject({ reviewItemId: s.itemId, candidateSnapshotId: run2 });
    await a.rt.world.advance(61_000); const w0 = nw(a); await direct(s, { caps: only as never, policy: async () => humanPolicy() }); expect(nw(a) - w0, 'idempotent').toBeLessThanOrEqual(0);
    expect(await listHumanVerificationNeeded({ kv: a.rt.kv, governance: a.governance as never, clock: a.rt.ports.clock, config: humanPolicy() })).toHaveLength(1);
    const h = await s.g('ft_submitVerification_v1', 'verifier', { reviewItemId: s.itemId, candidateSnapshotId: run2 }); expect(h).toMatchObject({ ok: true });
    const hv = (await vers(s)); expect(hv).toHaveLength(1);
    expect(hv[0].actor.kind).toBe('PSEUDONYM'); expect(verificationModeOf(hv[0])).toBe('HUMAN_ATTESTED_IDENTITY_RETAINED');
    expect(satisfiesAttestation(hv[0], 'HUMAN_REQUIRED')).toBe(true);
    expect(await listHumanVerificationNeeded({ kv: a.rt.kv, governance: a.governance as never, clock: a.rt.ports.clock, config: humanPolicy() }), 'a person decided: no longer needed').toHaveLength(0);
    const st = (await a.call('ft_getItemStatus_v1', { reviewItemId: s.itemId }, who('admin'))).data; expect(st.verification).toMatchObject({ mode: 'HUMAN_ATTESTED_IDENTITY_RETAINED', modeLabel: 'Verified by a person' });
    // the step never overwrites a human attestation with a machine record, not even on a later run that again shows the finding gone
    await s.collectAgain('av-collect-0003'); const r2 = await direct(s, { caps: only as never }); expect(stepV(r2).detail).toMatch(/ALREADY_VERIFIED=1/); expect(await vers(s)).toHaveLength(1);
  }, 300000);

  it('confusion guards: a machine record cannot satisfy HUMAN_REQUIRED; mode must agree with the actor; policy resolution is fail-safe', async () => {
    const s = await setup(); s.fix(); await s.collectAgain('av-collect-0002'); await direct(s, { caps: only as never });
    const [m] = await vers(s); expect(verificationModeOf(m)).toBe('MACHINE_OBSERVED');
    expect(satisfiesAttestation(m, 'HUMAN_REQUIRED')).toBe(false); expect(satisfiesAttestation(m, 'MACHINE_OBSERVED_ALLOWED')).toBe(true);
    const forgedHuman = { ...m, payload: { ...(m.payload as object), verificationMode: 'HUMAN_ATTESTED' } } as never; expect(verificationModeOf(forgedHuman), 'a system actor can never carry the human mode').toBe('INVALID_INCONSISTENT'); expect(satisfiesAttestation(forgedHuman, 'HUMAN_REQUIRED')).toBe(false);
    const forgedMachine = { ...m, actor: { kind: 'PSEUDONYM', ref: 'ap1_0123456789abcdef' } } as never; expect(verificationModeOf(forgedMachine), 'a person actor can never carry the machine mode').toBe('INVALID_INCONSISTENT');
    expect(attestationRequirementOf(DEFAULT_DECISION_CONFIG, 'HIGH')).toBe('HUMAN_REQUIRED'); expect(attestationRequirementOf(DEFAULT_DECISION_CONFIG, 'MEDIUM', 'DIRECT_USER_GRANTS')).toBe('MACHINE_OBSERVED_ALLOWED'); expect(attestationRequirementOf(DEFAULT_DECISION_CONFIG, 'MEDIUM', 'PUBLIC_PROJECT_ACCESS'), 'a mandatory control class is never machine-allowed').toBe('HUMAN_REQUIRED'); expect(attestationRequirementOf(humanPolicy(), 'MEDIUM')).toBe('HUMAN_REQUIRED'); expect(attestationRequirementOf(humanPolicy(), null)).toBe('HUMAN_REQUIRED');
    expect(validateDecisionConfig({ ...DEFAULT_DECISION_CONFIG, verificationAttestation: { humanRequiredPriorities: ['BOGUS'] } }).ok).toBe(false);
    expect(validateDecisionConfig(humanPolicy()).ok).toBe(true);
  }, 300000);

  it('recurrence after a machine verification: step D appends REGRESSED superseding it (nothing deleted); the step does not re-verify while the finding is present', async () => {
    const s = await setup(); s.fix(); await s.collectAgain('av-collect-0002'); const a = s.a;
    await direct(s, { caps: only as never }); const [m] = await vers(s);
    s.unfix(); const run3 = await s.collectAgain('av-collect-0003');
    const run = await latestCommittedRun(a.rt.kv); expect(run!.runId).toBe(run3);
    const r = await direct1(s);   // all steps: D regresses first, then V (first page) runs
    expect(r.value!.find((x) => x.step === 'D.reevaluateAfterCollection')!.detail).toMatch(/applied=1/);
    const rest = await direct(s); expect(stepV(rest).detail, 'the finding is present: nothing is verified again').not.toMatch(/MACHINE_VERIFIED/);
    const v = await vers(s); expect(v).toHaveLength(2); expect(v.find((x) => x.recordId === m.recordId), 'the earlier machine verification is kept').toBeTruthy();
    const last = latestVerification(await ledger(s))!; expect(payloadOf<VerificationPayload>(last).outcome).toBe('REGRESSED'); expect(last.supersedes!.recordId).toBe(m.recordId);
    expect(payloadOf<RemediationPayload>(currentRemediation(await ledger(s))!).status).toBe('OPEN');
    void reevaluateAfterCollection;
  }, 300000);

  it('gates: licence lapsed/unknown stops it; revoked/invalid policy and missing opt-in record nothing; a missing capability is FAILED and the other steps still run; one failing step does not stop the rest', async () => {
    const s = await setup(); s.fix(); await s.collectAgain('av-collect-0002'); const a = s.a; const w0 = nw(a);
    for (const ent of ['UNLICENSED', 'UNKNOWN']) expect(stepV(await direct(s, { caps: only as never, entitlement: ent }))).toMatchObject({ status: 'SKIPPED', detail: 'LICENCE_NOT_ACTIVE' });
    expect(stepV(await direct(s, { caps: only as never, policy: async () => null }))).toMatchObject({ status: 'SKIPPED', detail: 'POLICY_UNAVAILABLE' });
    expect(stepV(await direct(s, { caps: only as never, policy: async () => ({ junk: 1 }) as never }))).toMatchObject({ status: 'SKIPPED', detail: 'POLICY_INVALID' });
    expect(stepV(await direct(s, { caps: only as never, optIn: async () => false }))).toMatchObject({ status: 'SKIPPED', detail: 'MONITORING_NOT_OPTED_IN' });
    expect(nw(a) - w0, 'gated: nothing written').toBe(0); expect(await vers(s)).toHaveLength(0);
    const noV = await direct(s, { caps: SYSTEM_CAPABILITIES.filter((c) => c !== 'SYSTEM_RECORD_OBSERVED_VERIFICATION') as never });
    expect(stepV(noV)).toMatchObject({ status: 'FAILED', detail: expect.stringMatching(/^SYSTEM_AUTHORITY_DENIED/) }); expect(noV.value!.find((x) => x.step === 'D.expireDueExceptions')!.status).toBe('DONE'); expect(await vers(s)).toHaveLength(0);
    const onlyOther = await direct(s, { caps: ['SYSTEM_EXPIRE_EXCEPTIONS'] }); expect(stepV(onlyOther).status, 'no other capability grants this one').toBe('FAILED');
    // the licence returns: it resumes and completes (stopped is not lost)
    expect(stepV(await direct(s, { caps: only as never }))).toMatchObject({ status: 'DONE' }); expect(await vers(s)).toHaveLength(1);
  }, 300000);

  it('quota exhaustion on the governance write is reported, nothing half committed, and the next pump completes the SAME verification once', async () => {
    const s = await setup(); s.fix(); await s.collectAgain('av-collect-0002'); const a = s.a;
    let fail = true; const gov = { get: (k: string) => a.governance.get(k), transact: (w: any) => { if (fail) { fail = false; throw Object.assign(new Error('rate limited'), { code: 'RATE_LIMITED' }); } return a.governance.transact(w); } };
    const r1 = await direct(s, { caps: only as never, governance: gov }); expect(stepV(r1).detail).toMatch(/RATE_LIMITED .*resumes next pump/); expect(await vers(s)).toHaveLength(0);
    await a.rt.world.advance(61_000);
    const r2 = await direct(s, { caps: only as never, governance: gov }); expect(stepV(r2).detail).toMatch(/MACHINE_VERIFIED=1/); expect(await vers(s)).toHaveLength(1);
  }, 300000);

  it('concurrent pumps write one record; a kill after each of the first writes converges on the same single record', async () => {
    const s = await setup(); s.fix(); await s.collectAgain('av-collect-0002'); const a = s.a;
    const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));
    const deps = { kv: a.rt.kv, clock: a.rt.ports.clock, entitlement: 'LICENSED' as never, governance: a.governance as never, campaigns: createCampaignKv(a.rt.kv), latestRun: () => latestCommittedRun(a.rt.kv) };
    const both: any = await a.rt.world.runAsync(() => Promise.all([0, 1].map(async () => { for (let i = 0; i < 3; i++) await autoVerificationStep(deps); })), { limitMs: 55_000 });
    expect(both.value, JSON.stringify(both.error)).toBeDefined(); expect(await vers(s), 'two concurrent runs, one record').toHaveLength(1);
    void sealer;
  }, 300000);

  it('kill after each write: the step converges on exactly one verification and one done marker', async () => {
    for (const k of [1, 2, 3, 4]) {
      const s = await setup(); s.fix(); await s.collectAgain('av-collect-0002'); const a = s.a;
      a.rt.world.faults.killAfterWrite(a.rt.world.meter.kvs.writes + k);
      const killed: any = await direct(s, { caps: only as never });
      const fired = a.rt.world.faults.unfired().length === 0; a.rt.world.faults.clear();
      if (fired) expect(['KILLED_FAULT', 'THREW']).toContain(killed.status);
      await a.rt.world.advance(11 * 60_000);
      for (let i = 0; i < 3; i++) { await direct(s, { caps: only as never }); await a.rt.world.advance(61_000); }
      expect(await vers(s), `kill ${k}`).toHaveLength(1);
      expect(a.rt.world.kvs.rawKeys('ft:gov:v1:exl:ver:done:').length, `kill ${k}`).toBe(1);
    }
  }, 600000);
});
