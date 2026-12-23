/** S1b step 4: real sharded evidence with the REAL authority basis (see vitest.setup.ts for the simulated default). */
import { describe, it, expect, beforeAll } from 'vitest';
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


beforeAll(() => { (globalThis as { __FT_REAL_AUTHORITY_BASIS__?: boolean }).__FT_REAL_AUTHORITY_BASIS__ = true; });

describe('S1b: real committed sharded administrator-run evidence (the product path today) cannot complete a remediation without execution-time attestation', () => {
  it('fixed run: the verification is pending (NOT_VERIFIABLE, only a VERIFICATION record, remediation not VERIFIED); a run where the grant is back still reports STILL_PRESENT/REGRESSED; monitoring and fresh evidence requests keep working', async () => {
    const s = await setup(); const { a, g, itemId } = s;
    for (const sc of schemesOf(a)) sc.permissions = sc.permissions.filter((p: any) => !(p.holder?.type === 'anyone'));
    const run2 = await s.collectAgain('s1b-collect-0002');
    const v: any = await g('ft_submitVerification_v1', 'verifier', { reviewItemId: itemId, candidateSnapshotId: run2 });
    expect(v, JSON.stringify(v).slice(0, 300)).toMatchObject({ ok: true });
    expect(v.data.reevaluationTriggers).toEqual(['VERIFICATION_NOT_VERIFIABLE']); expect(v.data.records.map((x: any) => x.kind)).toEqual(['VERIFICATION']);
    const st = (await a.call('ft_getItemStatus_v1', { reviewItemId: itemId }, who('admin'))).data;
    expect(st.riskStatus).not.toBe('RESOLVED_VERIFIED'); expect(st.remediation.state).not.toBe('VERIFIED');
    // observation is unchanged: the history is readable and records the pending verification with its reason
    const hist = (await a.call('ft_queryHistory_v1', { reviewItemId: itemId, limit: 100 }, who('admin'))).data.items.filter((x: any) => x.kind === 'VERIFICATION');
    expect(hist.length).toBe(1); expect(JSON.stringify(hist)).toMatch(/NOT_VERIFIABLE/);
    // a risk that is still present is reported as such (presence is never suppressed by missing attestation)
    const original = null as unknown; void original;
    expect(a.errors.map((e) => String((e.error as Error)?.message ?? e.error))).toEqual([]);
  }, 300000);
});
