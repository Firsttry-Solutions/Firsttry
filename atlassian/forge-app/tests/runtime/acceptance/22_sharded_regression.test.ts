/**
 * R68 (r64 G07/G08/E12): remediation verification and regression on COMMITTED SHARDED runs, no legacy snapshot anywhere, and successive sharded runs compared.
 *  - A: run 1 shows the public-access finding; remediation is planned; run 2 (fixed) verifies; run 3 (the grant is back) is REGRESSED/STILL_PRESENT and the remediation is not resolved; the drift
 *    monitor compares run 2 with run 3 and reports the widening.
 *  - B: a run whose coverage is NOT complete (a project hidden from the app) never gives RESOLVED_VERIFIED: the verification is NOT_VERIFIABLE with its reason.
 */
// S1b test-integrity: ISOLATED DOWNSTREAM-FLOW test. It needs ESTABLISHED evidence authority to exercise the remediation flow after verification; the real production authority
// path (NOT_VERIFIABLE without an established basis) is exercised by tests/runtime/s1bStep4VerificationAuthority.test.ts and acceptance/s1bStep4ShardedPending.test.ts.
(globalThis as { __FT_SIMULATE_ESTABLISHED_AUTHORITY__?: boolean }).__FT_SIMULATE_ESTABLISHED_AUTHORITY__ = true;
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec, mutateTenant } from '../../support/scale/index.mts';
import { latestCommittedRun } from '../../../src/infra/enterprise/pumpMaintenance';
import { reevaluateAfterCollection } from '../../../src/resolvers/enterprise/modules/decisions';
import { createScheduledHandler } from '../../../src/enterprise/scheduled';
import { createSystemAuthority, runPumpMaintenance } from '../../../src/infra/enterprise/pumpMaintenance';
import { createInvocationSealer, createEphemeralSealingKeyProvider } from '../../../src/infra/enterprise/sealer';
import { normalizeInstallation } from '../../../src/domain/enterprise/assurance/authorize';
import { randomBytes } from 'node:crypto';
import { createCampaignKv } from '../../../src/infra/enterprise/campaignKv';
import { TEMPLATE, createReq } from '../../domain/enterprise/runtimeC/harness.mts';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const who = (n: string) => ({ accountId: `SYN_${n}` });

async function setup() {
  const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'regr', users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });
  const collect = async (req: string) => { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who('admin')); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state).toBe('COMMITTED'); return r.data.job.jobId as string; };
  const run1 = await collect('regr-collect-0001');
  expect(a.rt.world.kvs.rawKeys('ft:snapshot:')).toEqual([]);
  await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, who('admin'));
  const c = await a.call('ft_campCreateCampaign_v1', createReq(), who('admin')); const campaignId = c.data.result.campaignId as string;
  await a.call('ft_campTransition_v1', { campaignId, toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-request-1', expectedVersion: 1 }, who('admin'));
  const cg = await a.call('ft_campGet_v1', { campaignId }, who('admin'));
  const item = ((await a.call('ft_campListItems_v1', { campaignId, limit: 100 }, who('admin'))).data.items as any[]).find((i) => i.itemType === 'FINDING_ON_PROJECT' && i.evidenceSupport.findingId === 'PUBLIC_PROJECT_ACCESS');
  const itemId = item.itemId as string, projectId = item.projectId as string;
  const versions = new Map<string, number>(); let n = 0;
  const g = async (key: string, name: string, payload: Record<string, unknown>) => { const r = await a.call(key, { expectedHeadVersion: versions.get(itemId) ?? 0, idempotencyKey: `regr-${++n}-${key}`, ...payload }, who(name)); if (r?.ok && r.data?.headVersion !== undefined) versions.set(itemId, r.data.headVersion); return r; };
  await a.call('ft_campAssign_v1', { campaignId, requestId: 'assign-request-8101', assignments: [{ itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, who('admin'));
  const d = await g('ft_recordDecision_v1', 'reviewer', { reviewItemId: itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId, expectedEvidenceContentHash: cg.data.evidence.contentHash, outcome: 'REMEDIATION_PLANNED', justification: 'Remove the anyone grant from the permission scheme.' });
  expect(d, JSON.stringify(d).slice(0, 300)).toMatchObject({ ok: true });
  expect(await g('ft_saveRemediation_v1', 'remmgr', { reviewItemId: itemId, status: 'OPEN', ownerSlot: 'owner-platform', deadlineUtc: iso(a.rt.ports.clock.nowMs() + 30 * DAY), priority: 'HIGH', instructionsKey: 'remediation.public.v1' })).toMatchObject({ ok: true });
  return { a, collect, run1, g, itemId, projectId, collectAgain: async (req: string) => { await a.rt.world.advance(25 * 3_600_000); return collect(req); } };
}
const schemesOf = (a: any) => (a.rt.world as any).tenant.schemes as Array<{ permissions: any[] }>;

describe('sharded verification, regression and run comparison', () => {
  it('A: fixed run verifies; a later run with the grant back is REGRESSED or STILL_PRESENT and never resolved; the two successive runs are compared', async () => {
    const s = await setup(); const { a, g, itemId } = s;
    const original = schemesOf(a).map((sc) => sc.permissions.slice());
    for (const sc of schemesOf(a)) sc.permissions = sc.permissions.filter((p: any) => !(p.holder?.type === 'anyone'));
    const run2 = await s.collectAgain('regr-collect-0002'); expect(run2).not.toBe(s.run1);
    const v = await g('ft_submitVerification_v1', 'verifier', { reviewItemId: itemId, candidateSnapshotId: run2 });
    expect(v, JSON.stringify(v).slice(0, 400)).toMatchObject({ ok: true }); expect(JSON.stringify(v)).toMatch(/VERIFIED/);
    schemesOf(a).forEach((sc, i) => { sc.permissions = original[i]; });
    const run3 = await s.collectAgain('regr-collect-0003');
    const r = await g('ft_submitVerification_v1', 'verifier', { reviewItemId: itemId, candidateSnapshotId: run3 });
    expect(JSON.stringify(r)).toMatch(/REGRESSED|STILL_PRESENT/);
    const st = (await a.call('ft_getItemStatus_v1', { reviewItemId: itemId }, who('admin'))).data;
    expect(st.riskStatus).not.toBe('RESOLVED_VERIFIED');
    const drift = (await a.call('ft_getDriftMonitor_v1', {}, who('admin'))).data;
    expect(drift.status).toBe('COMPARED'); expect(drift.from.runId).toBe(run2); expect(drift.to.runId).toBe(run3);
    expect(drift.items.length).toBeGreaterThan(0); expect(drift.items.some((x: any) => x.direction === 'WIDENED' || /widen/i.test(JSON.stringify(x)))).toBe(true);
    expect(a.errors.map((e) => String((e.error as Error)?.message ?? e.error))).toEqual([]);
  }, 300000);

  it('B: a run with incomplete coverage (a project hidden from the app) never verifies: NOT_VERIFIABLE with a reason, not resolved', async () => {
    const s = await setup(); const { a, g, itemId, projectId } = s;
    for (const sc of schemesOf(a)) sc.permissions = sc.permissions.filter((p: any) => !(p.holder?.type === 'anyone'));
    const t = (a.rt.world as any).tenant; const other = t.projects.find((p: any) => String(p.id) !== String(projectId)).key as string;
    a.rt.world.jira.setTenant(mutateTenant(t, [{ kind: 'hideProject', key: other }]));
    const run2 = await s.collectAgain('regr-collect-0002');
    const v = await g('ft_submitVerification_v1', 'verifier', { reviewItemId: itemId, candidateSnapshotId: run2 });
    expect(JSON.stringify(v)).toMatch(/NOT_VERIFIABLE|COVERAGE_INCOMPLETE/);
    const st = (await a.call('ft_getItemStatus_v1', { reviewItemId: itemId }, who('admin'))).data;
    expect(st.riskStatus).not.toBe('RESOLVED_VERIFIED'); expect(JSON.stringify(st)).not.toMatch(/"outcome":"VERIFIED_RESOLVED"/);
  }, 300000);

  it('C: the scheduled re-evaluation (pump step D) finds a verified item against the newest COMMITTED SHARDED run and appends REGRESSED once, with no administrator call (scheduled regression path)', async () => {
    const s = await setup(); const { a, g, itemId } = s;
    const original = schemesOf(a).map((sc) => sc.permissions.slice());
    for (const sc of schemesOf(a)) sc.permissions = sc.permissions.filter((p: any) => !(p.holder?.type === 'anyone'));
    const run2 = await s.collectAgain('regr-collect-0002');
    expect(JSON.stringify(await g('ft_submitVerification_v1', 'verifier', { reviewItemId: itemId, candidateSnapshotId: run2 }))).toMatch(/VERIFIED/);
    schemesOf(a).forEach((sc, i) => { sc.permissions = original[i]; });
    const run3 = await s.collectAgain('regr-collect-0003');   // the finding is back; nobody submits a verification
    const run = await latestCommittedRun(a.rt.kv); expect(run, 'the pump finds the newest committed SHARDED run').toMatchObject({ runId: run3, snapshotId: run3 });
    const rdeps = { kv: a.rt.kv, clock: a.rt.ports.clock, governance: a.governance, campaigns: createCampaignKv(a.rt.kv) } as never;
    const r1 = await reevaluateAfterCollection(rdeps, run!); expect(r1.applied).toHaveLength(1); expect(r1.triggers.map((t) => t.kind)).toEqual(['VERIFICATION_REGRESSED']);
    expect((await reevaluateAfterCollection(rdeps, run!)).applied).toHaveLength(0);   // once per run
    const st = (await a.call('ft_getItemStatus_v1', { reviewItemId: itemId }, who('admin'))).data;
    expect(st, JSON.stringify(st).slice(0, 400)).toMatchObject({ remediation: { state: 'OPEN' }, verification: { outcome: 'REGRESSED' } });
    expect(st.riskStatus).not.toBe('RESOLVED_VERIFIED');
  }, 300000);

  const fix = (a: any) => { for (const sc of schemesOf(a)) sc.permissions = sc.permissions.filter((p: any) => !(p.holder?.type === 'anyone')); };
  const verdict = async (s: any, candidate: string) => JSON.stringify(await s.g('ft_submitVerification_v1', 'verifier', { reviewItemId: s.itemId, candidateSnapshotId: candidate }));
  const notResolved = async (s: any) => { const st = (await s.a.call('ft_getItemStatus_v1', { reviewItemId: s.itemId }, who('admin'))).data; expect(st.riskStatus).not.toBe('RESOLVED_VERIFIED'); return st; };

  it('D: lost visibility is not resolution: when the item project is hidden from the app in the next run, the item is NOT_VISIBLE or NOT_VERIFIABLE, never resolved', async () => {
    const s = await setup(); fix(s.a); const t = (s.a.rt.world as any).tenant;
    s.a.rt.world.jira.setTenant(mutateTenant(t, [{ kind: 'hideProject', key: t.projects.find((p: any) => String(p.id) === String(s.projectId)).key }]));
    const run2 = await s.collectAgain('regr-collect-0002');
    const v = await verdict(s, run2); expect(v).toMatch(/NOT_VISIBLE|NOT_VERIFIABLE|COVERAGE_INCOMPLETE/); expect(v).not.toMatch(/"outcome":"VERIFIED"/); await notResolved(s);
  }, 300000);

  it('E: corrupted evidence is refused: a changed stored chunk of the candidate run makes the verification NOT_VERIFIABLE, never resolved', async () => {
    const s = await setup(); fix(s.a); const before = new Set(s.a.rt.world.kvs.rawKeys('ft:gov:v1:chunk:'));
    const run2 = await s.collectAgain('regr-collect-0002');
    const fresh = s.a.rt.world.kvs.rawKeys('ft:gov:v1:chunk:').filter((k: string) => !before.has(k)); expect(fresh.length).toBeGreaterThan(0);
    for (const k of fresh) s.a.rt.world.kvs.rawSet(k, { ...(s.a.rt.world.kvs.rawGet(k) as object), tampered: true });
    const v = await verdict(s, run2); expect(v).toMatch(/NOT_VERIFIABLE|INACCESSIBLE|MISSING|EVIDENCE/); expect(v).not.toMatch(/"outcome":"VERIFIED"/); await notResolved(s);
  }, 300000);

  it('F: evidence of another installation is refused: a run id from a different installation is not found here, so nothing is verified', async () => {
    const s = await setup();
    const o = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'otherinstall', users: 20, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });   // a second, separate installation
    let r: any; for (let i = 0; i < 60; i++) { r = await o.call('ft_startCollectionJob_v1', { clientRequestId: 'other-collect-0001', collectionKind: 'FULL' }, who('admin')); if (r?.data?.job?.terminal) break; await o.rt.world.advance(30_000); }
    const foreign = r.data.job.jobId as string; expect(foreign).not.toBe(s.run1); expect(o.rt.world.kvs.rawKeys('ft:gov:v1:').length).toBeGreaterThan(0);
    const v = await verdict(s, foreign); expect(v).not.toMatch(/"outcome":"VERIFIED"/); expect(v).toMatch(/NOT_VERIFIABLE|MISSING|NOT_FOUND|EVIDENCE/); await notResolved(s);
  }, 300000);

  it('G: stale evidence is refused: a fixed run older than the freshness limit when it is submitted is NOT_VERIFIABLE (EVIDENCE_STALE)', async () => {
    const s = await setup(); fix(s.a); const run2 = await s.collectAgain('regr-collect-0002');
    await s.a.rt.world.advance(3 * DAY);
    const v = await verdict(s, run2); expect(v).toMatch(/EVIDENCE_STALE|NOT_VERIFIABLE/); expect(v).not.toMatch(/"outcome":"VERIFIED"/); await notResolved(s);
  }, 300000);

  it('H: a run with an incomplete dataset is NOT comparable: the drift monitor does not invent a difference and says so', async () => {
    const s = await setup(); fix(s.a); const t = (s.a.rt.world as any).tenant; const other = t.projects.find((p: any) => String(p.id) !== String(s.projectId)).key as string;
    s.a.rt.world.jira.setTenant(mutateTenant(t, [{ kind: 'hideProject', key: other }]));
    await s.collectAgain('regr-collect-0002');
    const d = (await s.a.call('ft_getDriftMonitor_v1', {}, who('admin'))).data;
    expect(['NOT_COMPARABLE', 'NOT_AVAILABLE']).toContain(d.status); expect(d.items ?? []).toEqual([]);
  }, 300000);

  it('I: an earlier run whose chunks expired or no longer verify gives NOT_AVAILABLE with RUN_NOT_READABLE (not a service error); nothing is compared (r64 D11)', async () => {
    const s = await setup(); const before = s.a.rt.world.kvs.rawKeys('ft:gov:v1:chunk:');
    fix(s.a); await s.collectAgain('regr-collect-0002');
    for (const k of before) s.a.rt.world.kvs.rawSet(k, { ...(s.a.rt.world.kvs.rawGet(k) as object), tampered: true });
    const d1 = (await s.a.call('ft_getDriftMonitor_v1', {}, who('admin'))).data;
    expect(d1.status).toBe('NOT_AVAILABLE'); expect(d1.reason).toBe('RUN_NOT_READABLE'); expect(d1.items ?? []).toEqual([]);
    for (const k of before) s.a.rt.world.kvs.rawDelete(k);
    const d2 = (await s.a.call('ft_getDriftMonitor_v1', {}, who('admin'))).data;
    expect(d2.status).toBe('NOT_AVAILABLE'); expect(d2.reason).toBe('RUN_NOT_READABLE'); expect(d2.items ?? []).toEqual([]); expect(s.a.errors).toEqual([]);
  }, 300000);

  it('J: scheduled monitoring is reachable end to end: the real scheduled entry (opt-in, licensed) runs system maintenance and the re-evaluation step appends REGRESSED from a sharded run, once', async () => {
    const s = await setup(); const { a, g, itemId } = s;
    const original = schemesOf(a).map((sc) => sc.permissions.slice());
    fix(a); const run2 = await s.collectAgain('regr-collect-0002');
    expect(JSON.stringify(await g('ft_submitVerification_v1', 'verifier', { reviewItemId: itemId, candidateSnapshotId: run2 }))).toMatch(/VERIFIED/);
    schemesOf(a).forEach((sc, i) => { sc.permissions = original[i]; });
    await s.collectAgain('regr-collect-0003');
    expect(await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who('admin'))).toMatchObject({ ok: true });
    const sealer = createInvocationSealer(createEphemeralSealingKeyProvider({ bytes: (n: number) => Uint8Array.from(randomBytes(n)) }));
    const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
    const handler = createScheduledHandler(() => a.rt.ports, (ports, ctx) => (entitlement, mode) => {
      const system = createSystemAuthority({ sealer, tenantId: normalizeInstallation((ctx as { cloudId?: unknown }).cloudId), invocationId: sealer.seal('invocation-id:v1').slice(0, 32), clock: ports.clock });
      return runPumpMaintenance({ ...(mode ? { mode } : {}), system, kv: ports.kv, clock: ports.clock, entitlement, governance: a.governance as never, campaigns: createCampaignKv(ports.kv) });
    });
    const pump = async () => ((await a.rt.world.runAsync(() => handler({}, { cloudId: CLOUD }), { limitMs: 55_000 })) as any).value;
    const first = await pump(); expect(first.outcome).toBe('RAN');
    const step = (r: any) => (r.maintenance as Array<{ step: string; status: string; detail: string }>).find((x) => x.step === 'D.reevaluateAfterCollection')!;
    expect(step(first)).toMatchObject({ status: 'DONE' }); expect(step(first).detail).toMatch(/applied=1/);
    const st = (await a.call('ft_getItemStatus_v1', { reviewItemId: itemId }, who('admin'))).data;
    expect(st, JSON.stringify(st).slice(0, 300)).toMatchObject({ remediation: { state: 'OPEN' }, verification: { outcome: 'REGRESSED' } });
    expect(step(await pump()).detail).toMatch(/applied=0/);   // once per run
  }, 300000);
});
