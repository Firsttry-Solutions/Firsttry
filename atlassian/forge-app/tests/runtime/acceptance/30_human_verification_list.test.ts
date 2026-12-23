/**
 * R76 human-verification-needed list: production-composed pump (composeMaintenance, the ONE composition the shipped handler uses), default policy (CRITICAL needs a person), read-time revalidation
 * (recurrence, freshness, policy, attestation, retention, incomplete enumeration), viewer authority through the real resolver registry, and the briefing section. Harness proof only (FakeKvs, fake
 * clock, simulated Jira): NOT hosted.
 */
// S1b test-integrity: ISOLATED DOWNSTREAM-FLOW test. It needs ESTABLISHED evidence authority to exercise the remediation flow after verification; the real production authority
// path (NOT_VERIFIABLE without an established basis) is exercised by tests/runtime/s1bStep4VerificationAuthority.test.ts and acceptance/s1bStep4ShardedPending.test.ts.
(globalThis as { __FT_SIMULATE_ESTABLISHED_AUTHORITY__?: boolean }).__FT_SIMULATE_ESTABLISHED_AUTHORITY__ = true;
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { composeMaintenance } from '../../../src/enterprise/scheduled';
import { latestCommittedRun, createSystemAuthority, runPumpMaintenance } from '../../../src/infra/enterprise/pumpMaintenance';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { normalizeInstallation } from '../../../src/domain/enterprise/assurance/authorize';
import { randomBytes } from 'node:crypto';
import { readHumanVerificationList, HUMAN_LIST } from '../../../src/infra/enterprise/autoVerificationStep';
import { createCorrectiveLinkPort } from '../../../src/infra/enterprise/correctiveLinkPort';
import { currentVerificationPolicy } from '../../../src/infra/enterprise/verificationPolicy';
import { createCampaignKv } from '../../../src/infra/enterprise/campaignKv';
import { createKvBriefingStore } from '../../../src/infra/enterprise/systemGovernanceSteps';
import { createRemediationModule, remediationSubjectOf } from '../../../src/resolvers/enterprise/modules/remediation';
import { registerEnterpriseModules } from '../../../src/resolvers/enterprise/registry';
import { declareWiring } from '../../../src/resolvers/enterprise/modules';
import { remediationLinkKey } from '../../../src/domain/enterprise/storageKeys';
import { loadLedger, payloadOf, verificationModeOf, DEFAULT_DECISION_CONFIG, DEFAULT_VERIFICATION_ATTESTATION, attestationRequirementOf, type DecisionConfig, type VerificationPayload } from '../../../src/domain/enterprise/decisions';
import { viewBriefing } from '../../../src/domain/enterprise/briefing/view';
import { TEMPLATE, createReq } from '../../domain/enterprise/runtimeC/harness.mts';
import { LICENSE, request } from '../../support/enterprise/runtime.mts';

const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const DAY = 86_400_000; const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();
const who = (n: string) => ({ accountId: `SYN_${n}` });
const V = 'V.recordObservedVerification', B = 'B.generateBriefings';

/** R76b: DIRECT_USER_GRANTS is a DISCRETIONARY class (machine-observed verification possible below the human-required priorities); PUBLIC_PROJECT_ACCESS is a MANDATORY class (always an independent person). */
async function setup(priority: 'CRITICAL' | 'HIGH' | 'MEDIUM' = 'CRITICAL', finding: 'DIRECT_USER_GRANTS' | 'PUBLIC_PROJECT_ACCESS' = 'DIRECT_USER_GRANTS') {
  const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'hvlist', users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });
  const collect = async (req: string) => { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who('admin')); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); return r.data.job.jobId as string; };
  await collect('hv-collect-0001');
  await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, who('admin'));
  const c = await a.call('ft_campCreateCampaign_v1', createReq({ scope: { projectIds: null, grantKinds: ['PUBLIC', 'ANY_LOGGED_IN', 'GROUP', 'ROLE', 'DIRECT_USER'], findingTypes: [finding] } }), who('admin')); const campaignId = c.data.result.campaignId as string;
  await a.call('ft_campTransition_v1', { campaignId, toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-request-1', expectedVersion: 1 }, who('admin'));
  const cg = await a.call('ft_campGet_v1', { campaignId }, who('admin'));
  const item = ((await a.call('ft_campListItems_v1', { campaignId, limit: 100 }, who('admin'))).data.items as any[]).find((i) => i.itemType === 'FINDING_ON_PROJECT' && i.evidenceSupport.findingId === finding);
  const itemId = item.itemId as string, projectId = item.projectId as string;
  const versions = new Map<string, number>(); let n = 0;
  const g = async (key: string, name: string, payload: Record<string, unknown>) => { const r = await a.call(key, { expectedHeadVersion: versions.get(itemId) ?? 0, idempotencyKey: `hv-${++n}-${key}`, ...payload }, who(name)); if (r?.ok && r.data?.headVersion !== undefined) versions.set(itemId, r.data.headVersion); return r; };
  await a.call('ft_campAssign_v1', { campaignId, requestId: 'assign-request-8101', assignments: [{ itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, who('admin'));
  expect(await g('ft_recordDecision_v1', 'reviewer', { reviewItemId: itemId, findingId: finding, projectId, expectedEvidenceContentHash: cg.data.evidence.contentHash, outcome: 'REMEDIATION_PLANNED', justification: 'Remove the anyone grant from the permission scheme.' })).toMatchObject({ ok: true });
  expect(await g('ft_saveRemediation_v1', 'remmgr', { reviewItemId: itemId, status: 'OPEN', ownerSlot: 'owner-platform', deadlineUtc: iso(a.rt.ports.clock.nowMs() + 30 * DAY), priority, instructionsKey: 'remediation.public.v1' })).toMatchObject({ ok: true });
  const schemes = () => (a.rt.world as any).tenant.schemes as Array<{ permissions: any[] }>;
  const original = schemes().map((sc) => sc.permissions.slice());
  return { a, g, itemId, projectId, collect,
    collectAgain: async (req: string) => { await a.rt.world.advance(25 * HOUR); return collect(req); },
    fix: () => { for (const sc of schemes()) sc.permissions = sc.permissions.filter((p: any) => !(p.holder?.type === (finding === 'PUBLIC_PROJECT_ACCESS' ? 'anyone' : 'user'))); },
    unfix: () => { schemes().forEach((sc, i) => { sc.permissions = original[i]; }); } };
}
type S = Awaited<ReturnType<typeof setup>>;
/** The pump through the SHIPPED composition (composeMaintenance): the harness only supplies the governance store the Forge binding would. */
async function shippedPump(s: S) {
  const a = s.a; const run = composeMaintenance(a.rt.ports as never, { cloudId: CLOUD }, a.governance as never);
  let last: any[] = []; const details: string[] = [];   // the step is paged (ITEMS_PER_PUMP): the details of every pass are joined
  for (let i = 0; i < 4; i++) { const o: any = await a.rt.world.runAsync(() => run('LICENSED' as never), { limitMs: 55_000 }); if (o.value === undefined) throw new Error(`pump ${o.status}: ${o.error?.message}`); last = o.value; const v = last.find((x: any) => x.step === V); details.push(v?.detail ?? ''); if (!/^MORE/.test(v?.detail ?? '')) break; await a.rt.world.advance(61_000); }
  const vs = last.find((x: any) => x.step === V); if (vs) vs.detail = details.join(' | ');
  return last as Array<{ step: string; status: string; detail: string }>;
}
const listPorts = (s: S, o: { policy?: () => Promise<DecisionConfig | null>; latest?: boolean; link?: (id: string) => Promise<boolean> } = {}) => ({ kv: s.a.rt.kv, clock: s.a.rt.ports.clock, governance: s.a.governance as never, campaigns: createCampaignKv(s.a.rt.kv), policy: o.policy ?? (() => currentVerificationPolicy(s.a.rt.kv)), ...(o.latest === false ? {} : { latestRun: () => latestCommittedRun(s.a.rt.kv) }), ...(o.link ? { hasCorrectiveLink: o.link } : {}) });
const read = (s: S, o: Parameters<typeof listPorts>[1] = {}) => s.a.rt.world.runAsync(() => readHumanVerificationList(listPorts(s, o)), { limitMs: 55_000 }).then((r: any) => { if (r.value === undefined) throw new Error(`read ${r.status}`); return r.value as Awaited<ReturnType<typeof readHumanVerificationList>>; });
const vers = async (s: S) => { const l = await loadLedger(s.a.governance as never, { kind: 'ITEM', id: s.itemId }); if (l.status !== 'OK') throw new Error(l.code); return l.ledger.records.filter((r) => r.kind === 'VERIFICATION'); };
const stepOf = (r: any[], n: string) => r.find((x) => x.step === n);

describe('R76b default policy', () => {
  it('OWNER DEFAULT: CRITICAL and HIGH need an independent person; MEDIUM/LOW on an unclassified or discretionary control are machine-allowed; mandatory control classes ALWAYS need a person; the unknown priority is the safe side', () => {
    expect(DEFAULT_DECISION_CONFIG.verificationAttestation).toEqual(DEFAULT_VERIFICATION_ATTESTATION); expect(DEFAULT_VERIFICATION_ATTESTATION.humanRequiredPriorities).toEqual(['CRITICAL', 'HIGH']);
    const d = DEFAULT_DECISION_CONFIG;
    expect(['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].map((p) => attestationRequirementOf(d, p as never, 'F'))).toEqual(['HUMAN_REQUIRED', 'HUMAN_REQUIRED', 'MACHINE_OBSERVED_ALLOWED', 'MACHINE_OBSERVED_ALLOWED']);
    expect(attestationRequirementOf(d, null, 'F')).toBe('HUMAN_REQUIRED');
    expect(attestationRequirementOf(d, 'LOW', 'PUBLIC_PROJECT_ACCESS'), 'mandatory class: never machine-allowed whatever the priority').toBe('HUMAN_REQUIRED');
    expect(attestationRequirementOf(d, 'LOW', 'DIRECT_USER_GRANTS')).toBe('MACHINE_OBSERVED_ALLOWED');
    const flagged = { verificationAttestation: { humanRequiredPriorities: ['CRITICAL'] as const, independentReviewFindingIds: ['SOX_CONTROL'] } } as never;
    expect(attestationRequirementOf(flagged, 'LOW', 'SOX_CONTROL')).toBe('HUMAN_REQUIRED'); expect(attestationRequirementOf(flagged, 'LOW', 'OTHER')).toBe('MACHINE_OBSERVED_ALLOWED');
    expect(attestationRequirementOf(flagged, 'HIGH', 'F'), 'HIGH is configurable on a discretionary / unclassified control').toBe('MACHINE_OBSERVED_ALLOWED');
    expect(attestationRequirementOf({ verificationAttestation: { humanRequiredPriorities: [] } } as never, 'CRITICAL', 'F'), 'CRITICAL is a floor').toBe('HUMAN_REQUIRED');
  });
});

describe('R76 production composition: the machine-observed step runs in the pump on shipped ports', () => {
  it('MEDIUM plan on a discretionary control, default policy: composeMaintenance (the shipped composition) records ONE machine-observed verification and no Jira call is made', async () => {
    const s = await setup('MEDIUM'); s.fix(); await s.collectAgain('hv-collect-0002'); const j0 = s.a.rt.world.meter.jira.calls;
    const r = await shippedPump(s);
    expect(stepOf(r, V), JSON.stringify(r)).toMatchObject({ status: 'DONE' }); expect(stepOf(r, V).detail).toMatch(/MACHINE_VERIFIED=1/);
    const v = await vers(s); expect(v).toHaveLength(1); expect(verificationModeOf(v[0])).toBe('MACHINE_OBSERVED'); expect(payloadOf<VerificationPayload>(v[0]).outcome).toBe('VERIFIED');
    expect(s.a.rt.world.meter.jira.calls - j0).toBe(0);
  }, 300000);
  it('CRITICAL plan, default policy: the shipped composition records NOTHING and marks exactly one decision for a person; a machine observation is never the attestation', async () => {
    const s = await setup('CRITICAL'); s.fix(); const run2 = await s.collectAgain('hv-collect-0002');
    const r = await shippedPump(s);
    expect(stepOf(r, V).detail).toMatch(/HUMAN_VERIFICATION_NEEDED=1/); expect(await vers(s)).toHaveLength(0);
    const l = await read(s); expect(l).toMatchObject({ total: 1, incomplete: false });
    expect(l.items[0]).toMatchObject({ reviewItemId: s.itemId, findingId: 'DIRECT_USER_GRANTS', priority: 'CRITICAL', state: 'AWAITING_ATTESTATION', preparedBy: 'MACHINE_OBSERVATION', evidence: { snapshotId: run2 } });
    expect(l.items[0].remainingDecision).toMatch(/not an attestation/); expect(typeof l.items[0].evidence!.contentHash).toBe('string');
  }, 300000);
  it('corrective-link port: a confirmed (EXPLICIT / HUMAN_CONFIRMED, not retired) link in the stored ledger counts; retired, auto-suggested and absent do not; read-only', async () => {
    const s = await setup('HIGH'); const campaigns = createCampaignKv(s.a.rt.kv); const subject = await remediationSubjectOf(campaigns)(s.itemId);
    const port = createCorrectiveLinkPort({ governance: s.a.governance as never, subjectKeyOf: remediationSubjectOf(campaigns) });
    const put = async (links: unknown[], version: number | null) => { const r = await (s.a.governance as any).transact([{ key: subject.key, expectVersion: version, value: JSON.stringify({ v: 1, reviewItemId: s.itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: s.projectId, links, observations: [], events: [] }) }]); expect(r.status ?? r.ok).toBeTruthy(); };
    const lk = (source: string, retired = false) => ({ issueId: '501', source, confidenceAtLink: 'LINKED_EXPLICIT', linkedAtMs: 1, confirmedByRef: null, idempotencyKey: null, retired, retiredReason: null });
    expect(await port(s.itemId)).toBe(false);
    await put([lk('AUTO_STRONG')], null); expect(await port(s.itemId)).toBe(false);
    const cell = await (s.a.governance as any).get(subject.key); await put([lk('HUMAN_CONFIRMED', true)], cell.version); expect(await port(s.itemId)).toBe(false);
    const cell2 = await (s.a.governance as any).get(subject.key); await put([lk('HUMAN_CONFIRMED')], cell2.version); expect(await port(s.itemId)).toBe(true);
    expect(subject.key).toBe(remediationLinkKey(subject.subjectId));
  }, 300000);
});

describe('R76 the list revalidates at read time', () => {
  it('fresh need: ready evidence only, no Jira call, no repeated collection; once the freshness window passes the state is STALE_EVIDENCE (not approvable) and nothing is dropped silently', async () => {
    const s = await setup(); s.fix(); await s.collectAgain('hv-collect-0002'); await shippedPump(s);
    const j0 = s.a.rt.world.meter.jira.calls; const l = await read(s); expect(l.items.map((i) => i.state)).toEqual(['AWAITING_ATTESTATION']); expect(s.a.rt.world.meter.jira.calls - j0).toBe(0);
    await s.a.rt.world.advance(2 * DAY);
    const st = await read(s); expect(st.items.map((i) => i.state)).toEqual(['STALE_EVIDENCE']); expect(st.items[0].remainingDecision).toMatch(/cannot be attested/);
  }, 300000);
  it('recurrence: the finding present again in newer stored evidence is no longer "needed" (and the list never reads Jira)', async () => {
    const s = await setup(); s.fix(); await s.collectAgain('hv-collect-0002'); await shippedPump(s); expect((await read(s)).items).toHaveLength(1);
    s.unfix(); await s.collectAgain('hv-collect-0003'); const j0 = s.a.rt.world.meter.jira.calls;
    const l = await read(s); expect(l.items).toHaveLength(0); expect(l.dropped.RECURRED).toBe(1); expect(s.a.rt.world.meter.jira.calls - j0).toBe(0);
  }, 300000);
  it('policy change: a policy that no longer requires a person drops the item (the pump decides next run, never a click); an unavailable or invalid policy lists nothing and says so', async () => {
    const s = await setup('HIGH'); s.fix(); await s.collectAgain('hv-collect-0002'); await shippedPump(s);
    const machine = await read(s, { policy: async () => ({ ...DEFAULT_DECISION_CONFIG, verificationAttestation: { humanRequiredPriorities: [] } }) }); expect(machine.items).toHaveLength(0); expect(machine.dropped.POLICY_NOW_MACHINE_ALLOWED).toBe(1);
    const gone = await read(s, { policy: async () => null }); expect(gone).toMatchObject({ items: [], incomplete: true, incompleteReasons: ['POLICY_UNAVAILABLE'] });
    const bad = await read(s, { policy: async () => ({ nope: 1 }) as never }); expect(bad).toMatchObject({ items: [], incomplete: true });
  }, 300000);
  it('attestation by a person clears the item; a person attesting records HUMAN_ATTESTED (the machine observation never did)', async () => {
    const s = await setup(); s.fix(); const run2 = await s.collectAgain('hv-collect-0002'); await shippedPump(s);
    const l = await read(s); const h = await s.g('ft_submitVerification_v1', 'verifier', { reviewItemId: s.itemId, candidateSnapshotId: l.items[0].evidence!.snapshotId }); expect(h).toMatchObject({ ok: true });
    const v = await vers(s); expect(v).toHaveLength(1); expect(verificationModeOf(v[0])).toBe('HUMAN_ATTESTED_IDENTITY_RETAINED'); expect(payloadOf<VerificationPayload>(v[0]).candidateSnapshotId).toBe(run2);
    const after = await read(s); expect(after.items).toHaveLength(0); expect(after.dropped.ALREADY_ATTESTED).toBe(1);
  }, 300000);
  it('retention: an expired or deleted marker is not listed; an item without a plan or link is not listed', async () => {
    const s = await setup(); s.fix(); await s.collectAgain('hv-collect-0002'); await shippedPump(s);
    const keys = (await s.a.rt.kv.list('ft:gov:v1:exl:ver:need:', null, 50)).keys; expect(keys).toHaveLength(1);
    await s.a.rt.kv.delete(keys[0]); expect((await read(s)).items).toHaveLength(0);
    await s.a.rt.kv.set('ft:gov:v1:exl:ver:need:rvw_' + 'e'.repeat(32), { reviewItemId: 'rvw_' + 'e'.repeat(32), runId: 'r', candidateSnapshotId: 's', markedAtUtc: iso(0) }); const l = await read(s); expect(l.items).toHaveLength(0); expect(Object.keys(l.dropped).length).toBeGreaterThan(0);
  }, 300000);
  it('incomplete enumeration is disclosed: more markers than the scan cap sets incomplete + the reason (the count is a lower bound), never a silent truncation', async () => {
    const s = await setup(); for (let i = 0; i < HUMAN_LIST.MAX_MARKERS + 5; i++) { const id = `rvw_${i.toString(16).padStart(32, '0')}`; await s.a.rt.kv.set(`ft:gov:v1:exl:ver:need:${id}`, { reviewItemId: id, runId: 'r', candidateSnapshotId: 's', markedAtUtc: iso(0) }); }
    const l = await read(s); expect(l.incomplete).toBe(true); expect(l.incompleteReasons).toContain('MARKER_SCAN_CAP');
  }, 300000);
});

describe('R76 viewer authority through the real resolver registry; action is the existing submitVerification', () => {
  async function registry(s: S, visible: (viewer: string, projectId: string) => boolean) {
    const calls: Array<{ viewer: string; op: string }> = [];
    const module = createRemediationModule((req: any) => { const viewer = String(req?.context?.accountId); return { async projectKey(pid: string) { calls.push({ viewer, op: 'projectKey' }); return visible(viewer, pid) ? `K${pid}` : null; }, async search() { calls.push({ viewer, op: 'search' }); return { outcome: 'OK' as const, issues: [], nextCursor: null }; }, async getIssue() { return { outcome: 'NOT_VISIBLE_OR_GONE' as const }; } } as never; });
    const defs: Record<string, (r: unknown) => Promise<any>> = {};
    registerEnterpriseModules({ define: (k: string, f: any) => { defs[k] = f; } }, [declareWiring(module)], s.a.deps);
    const call = async (viewer: string, o: { probe?: 'ADMIN' | 'NOT_ADMIN'; license?: unknown } = {}) => { s.a.transport.script = o.probe ?? 'ADMIN'; try { const r = await s.a.rt.world.runUi(() => defs.ft_remDiscover_v1(request({ payload: { list: true }, accountId: `SYN_${viewer}`, license: 'license' in o ? o.license : LICENSE.active })), { limitMs: 25_000 }); if (r.status !== 'COMPLETED') throw new Error(`INVOCATION_${r.status}`); return r.value; } finally { s.a.transport.script = 'ADMIN'; } };
    return { call, calls };
  }
  it('an administrator sees the prepared item and its action data inside the EXISTING remediation list response; a viewer who cannot see the project sees nothing and no count; a plain user is refused; the app reads nothing from Jira', async () => {
    const s = await setup(); s.fix(); await s.collectAgain('hv-collect-0002'); await shippedPump(s);
    const j0 = s.a.rt.world.meter.jira.calls;
    const reg = await registry(s, (viewer) => viewer !== 'SYN_blind');
    const adm = await reg.call('admin'); expect(adm.ok, JSON.stringify(adm).slice(0, 300)).toBe(true);
    const hv = adm.data.humanVerification; expect(hv).toMatchObject({ heading: 'Decisions awaiting independent verification', shown: 1, total: 1, incomplete: false });
    expect(hv.items[0]).toMatchObject({ reviewItemId: s.itemId, state: 'AWAITING_ATTESTATION', headVersion: expect.any(Number), evidence: { snapshotId: expect.any(String) } });
    const blind = await reg.call('blind'); expect(blind.ok).toBe(true); expect(blind.data.humanVerification).toMatchObject({ items: [], shown: 0, total: 0, incomplete: false });
    expect(JSON.stringify(blind.data.humanVerification)).not.toContain(s.itemId);
    expect(await reg.call('nobody', { probe: 'NOT_ADMIN' })).toMatchObject({ ok: false });
    expect(await reg.call('admin', { license: LICENSE.expired ?? undefined })).toMatchObject({ ok: false });
    expect(reg.calls.every((c) => c.viewer.startsWith('SYN_'))).toBe(true);   // every Jira read is the invoking viewer's; the app identity never reads
    expect(s.a.rt.world.meter.jira.calls - j0, 'the app identity made no Jira call (the viewer reads here go through the injected fake)').toBe(0);
    // the action: the existing ft_submitVerification_v1 with exactly the prepared evidence; then the list no longer shows it
    const it0 = hv.items[0]; const sub = await s.a.call('ft_submitVerification_v1', { reviewItemId: s.itemId, candidateSnapshotId: it0.evidence.snapshotId, expectedHeadVersion: it0.headVersion, idempotencyKey: 'hv-ui-submit-1' }, who('verifier')); expect(sub).toMatchObject({ ok: true });
    expect((await reg.call('admin')).data.humanVerification.items).toHaveLength(0);
  }, 300000);
});

describe('R76 management briefing section', () => {
  it('the pump-generated briefing has the section "Decisions awaiting independent verification" with the item reference and states a machine observation is not an attestation; a viewer without the project sees it omitted', async () => {
    const s = await setup(); s.fix(); const run2 = await s.collectAgain('hv-collect-0002');
    // the briefing is made once per period: let the bounded verification step finish its pages first (the stored marker is what the briefing reads), then the shipped pump generates it
    for (let i = 0; i < 6; i++) { const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) })); const o: any = await s.a.rt.world.runAsync(() => runPumpMaintenance({ system: createSystemAuthority({ sealer, tenantId: normalizeInstallation(CLOUD), invocationId: sealer.seal('invocation:hv' + i) as never, clock: s.a.rt.ports.clock, capabilities: ['SYSTEM_RECORD_OBSERVED_VERIFICATION'] } as never), kv: s.a.rt.kv, clock: s.a.rt.ports.clock, governance: s.a.governance as never, campaigns: createCampaignKv(s.a.rt.kv), entitlement: 'LICENSED' as never } as never), { limitMs: 55_000 }); if (!/^MORE/.test(o.value.find((x: any) => x.step === V)?.detail ?? '')) break; await s.a.rt.world.advance(61_000); }
    await s.a.rt.world.advance(61_000);
    const r = await shippedPump(s); expect(stepOf(r, V).detail).toMatch(/^UP_TO_DATE/); expect(stepOf(r, B), JSON.stringify(stepOf(r, B))).toMatchObject({ status: 'DONE' });
    const store = createKvBriefingStore(s.a.rt.kv); const b = (await store.latest('admin'))!; const sec = b.sections.find((x) => x.id === 'AWAITING_INDEPENDENT_VERIFICATION')!;
    expect(sec.title).toBe('Decisions awaiting independent verification'); expect(sec.status).toBe('OK');
    expect(sec.statements.map((x) => x.text).join('\n'), JSON.stringify(sec)).toContain(s.itemId); expect(sec.statements[0].text).toContain(run2); expect(sec.notCovered.join(' ')).toMatch(/not an independent human attestation/);
    expect(sec.statements[0].scope).toEqual({ capability: 'VIEW_CAMPAIGNS', projectId: s.projectId });
    const allow = (ok: boolean) => ({ authorize: (c: any) => ({ allow: ok, capability: c }), projects: { visible: async () => false } });
    const full = await viewBriefing(store, b.briefingId, { authorize: (c: any) => ({ allow: true, capability: c }) }); expect(full.status === 'OK' && full.view.sections.find((x) => x.id === 'AWAITING_INDEPENDENT_VERIFICATION')!.statements.length).toBe(1);
    const narrow = await viewBriefing(store, b.briefingId, { authorize: (c: any) => ({ allow: c === 'VIEW_CAMPAIGNS', capability: c }), projects: { visible: async () => false } }); expect(narrow.status === 'OK' && narrow.view.sections.find((x) => x.id === 'AWAITING_INDEPENDENT_VERIFICATION')!.statements.length).toBe(0);
    expect((await viewBriefing(store, b.briefingId, allow(false))).status).toBe('DENIED');
  }, 300000);
});
