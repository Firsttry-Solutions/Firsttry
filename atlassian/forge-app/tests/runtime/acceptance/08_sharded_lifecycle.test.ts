/**
 * Acceptance 8 (R68 B1): the FULL governed lifecycle on COMMITTED SHARDED evidence, no legacy snapshot anywhere:
 * administrator collection with the deep datasets -> campaign (items from the sharded evidence) -> assignment -> decision -> independent approval -> exception -> revoke ->
 * remediation -> FRESH sharded collection that no longer shows the finding -> verification VERIFIED -> format 5 export -> offline verification.
 * Synthetic actors; identity persistence ON only here (default OFF).
 */
// S1b test-integrity: ISOLATED DOWNSTREAM-FLOW test. It needs ESTABLISHED evidence authority to exercise the remediation flow after verification; the real production authority
// path (NOT_VERIFIABLE without an established basis) is exercised by tests/runtime/s1bStep4VerificationAuthority.test.ts and acceptance/s1bStep4ShardedPending.test.ts.
(globalThis as { __FT_SIMULATE_ESTABLISHED_AUTHORITY__?: boolean }).__FT_SIMULATE_ESTABLISHED_AUTHORITY__ = true;
import { describe, it, expect } from 'vitest';
import { webcrypto } from 'node:crypto';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { TEMPLATE, createReq } from '../../domain/enterprise/runtimeC/harness.mts';
import { assembleExport } from '../../../src/domain/enterprise/reporting/exportAssembler';

process.env.FT_VERIFY_NO_MAIN = '1';
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();

describe('B1: the lifecycle on committed sharded evidence', () => {
  it('collection -> campaign -> assignment -> decision -> approval -> exception -> remediation -> verification -> export, all through registered keys', async () => {
    const a = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'life', users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });
    const who = (n: string) => ({ accountId: `SYN_${n}` });
    const collect = async (req: string) => { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who('admin')); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state, JSON.stringify(r).slice(0, 300)).toBe('COMMITTED'); return r.data.job.jobId as string; };
    const run1 = await collect('life-collect-0001');
    expect(a.rt.world.kvs.rawKeys('ft:snapshot:')).toEqual([]);   // NO legacy snapshot exists: everything below reads the sharded run

    // campaign from the sharded evidence
    expect(await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, who('admin'))).toMatchObject({ ok: true });
    const c = await a.call('ft_campCreateCampaign_v1', createReq(), who('admin')); expect(c, JSON.stringify(c).slice(0, 300)).toMatchObject({ ok: true });
    const campaignId = c.data.result.campaignId as string;
    expect(await a.call('ft_campTransition_v1', { campaignId, toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: 'activate-request-1', expectedVersion: 1 }, who('admin'))).toMatchObject({ ok: true });
    const cg = await a.call('ft_campGet_v1', { campaignId }, who('admin'));
    expect(cg.data.evidence).toMatchObject({ snapshotId: run1, collectionContext: 'ADMIN_INITIATED' });
    const items = (await a.call('ft_campListItems_v1', { campaignId, limit: 100 }, who('admin'))).data.items as any[];
    const item = items.find((i) => i.itemType === 'FINDING_ON_PROJECT' && i.evidenceSupport.findingId === 'PUBLIC_PROJECT_ACCESS');
    expect(item, 'the sharded evidence yields a reviewable public-access finding').toBeTruthy();
    const itemId = item.itemId as string, projectId = item.projectId as string;

    // governed flow
    const versions = new Map<string, number>(); let n = 0;
    const g = async (key: string, name: string, payload: Record<string, unknown>) => {
      const body = { expectedHeadVersion: versions.get(itemId) ?? 0, idempotencyKey: `life-${++n}-${key}`, ...payload };
      const r = await a.call(key, body, who(name)); if (r?.ok && r.data?.headVersion !== undefined) versions.set(itemId, r.data.headVersion); return r;
    };
    expect(await a.call('ft_campAssign_v1', { campaignId, requestId: 'assign-request-8001', assignments: [{ itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, who('admin'))).toMatchObject({ ok: true });
    const base = { reviewItemId: itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId, expectedEvidenceContentHash: cg.data.evidence.contentHash };
    const d1 = await g('ft_recordDecision_v1', 'reviewer', { ...base, outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', proposedExpiresAtUtc: iso(a.rt.ports.clock.nowMs() + 60 * DAY) });
    expect(d1, JSON.stringify(d1).slice(0, 300)).toMatchObject({ ok: true });
    expect(await g('ft_recordApproval_v1', 'reviewer', { subjectKind: 'ITEM', subjectId: itemId, targetRecordId: d1.data.primaryRecordId, targetContentHash: d1.data.primaryContentHash, outcome: 'APPROVED' })).toMatchObject({ ok: false, status: 'SELF_APPROVAL_PROHIBITED' });
    const ap = await g('ft_recordApproval_v1', 'approver', { subjectKind: 'ITEM', subjectId: itemId, targetRecordId: d1.data.primaryRecordId, targetContentHash: d1.data.primaryContentHash, outcome: 'APPROVED' });
    expect(ap, JSON.stringify(ap).slice(0, 300)).toMatchObject({ ok: true });
    const ex = await g('ft_createException_v1', 'excmgr', { reviewItemId: itemId, decisionRecordId: d1.data.primaryRecordId, approvalRecordId: ap.data.primaryRecordId, justification: 'Time-boxed exception while the migration completes.', expiresAtUtc: iso(a.rt.ports.clock.nowMs() + 30 * DAY), reviewByUtc: iso(a.rt.ports.clock.nowMs() + 10 * DAY) });
    expect(ex, JSON.stringify(ex).slice(0, 300)).toMatchObject({ ok: true });
    expect((await a.call('ft_getItemStatus_v1', { reviewItemId: itemId }, who('admin'))).data).toMatchObject({ riskStatus: 'RISK_ACCEPTED_ACTIVE' });
    // the exception is withdrawn, the remediation is planned and recorded
    expect(await g('ft_revokeException_v1', 'excmgr', { reviewItemId: itemId, exceptionRecordId: ex.data.primaryRecordId, reasonCode: 'RISK_ACCEPTANCE_WITHDRAWN' })).toMatchObject({ ok: true });
    const d2 = await g('ft_recordDecision_v1', 'reviewer', { ...base, outcome: 'REMEDIATION_PLANNED', justification: 'Remove the anyone grant from the permission scheme.' });
    expect(d2, JSON.stringify(d2).slice(0, 300)).toMatchObject({ ok: true });
    expect(await g('ft_saveRemediation_v1', 'remmgr', { reviewItemId: itemId, status: 'OPEN', ownerSlot: 'owner-platform', deadlineUtc: iso(a.rt.ports.clock.nowMs() + 30 * DAY), priority: 'HIGH', instructionsKey: 'remediation.public.v1' })).toMatchObject({ ok: true });

    // the condition is fixed in Jira; a FRESH sharded collection no longer shows it
    for (const sc of (a.rt.world as any).tenant.schemes) sc.permissions = sc.permissions.filter((p: any) => !(p.holder?.type === 'anyone'));
    await a.rt.world.advance(25 * 3_600_000);
    const run2 = await collect('life-collect-0002'); expect(run2).not.toBe(run1);
    const v = await g('ft_submitVerification_v1', 'verifier', { reviewItemId: itemId, candidateSnapshotId: run2 });
    expect(v, JSON.stringify(v).slice(0, 500)).toMatchObject({ ok: true });
    expect(JSON.stringify(v)).toMatch(/VERIFIED/);

    // export of the verifying run, assembled client-side and verified by the existing offline verifier
    const open = await a.call('ft_exportOpen_v1', { runRef: run2 }, who('admin')); expect(open, JSON.stringify(open).slice(0, 300)).toMatchObject({ ok: true });
    const hasher = { sha256Hex: async (b: Uint8Array) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
    const out: any = await assembleExport({ plan: open.data.plan ?? open.data, hasher, fetchPage: async (q: { planHash: string; pageIndex: number }) => { const r = await a.call('ft_exportPage_v1', { runRef: run2, planHash: q.planHash, pageIndex: q.pageIndex }, who('admin')); return r.ok ? { ok: true, data: r.data } : ({ ok: false, code: r.code ?? r.status ?? 'ERR' } as never); } });
    expect(out.status).toBe('COMPLETE');
    const mod: any = await import('../../../tools/verify_evidence_pack.mjs'); const zip = Buffer.from(out.zip);
    expect(mod.verifyPack(zip).ok).toBe(true);
    const bad = Buffer.from(zip); bad[Math.floor(bad.length / 2)] ^= 1; expect(mod.verifyPack(bad).ok).toBe(false);
    expect(a.errors.map((e) => String((e.error as Error)?.message ?? e.error))).toEqual([]);   // no handler failed anywhere in the lifecycle
  }, 300000);
});
