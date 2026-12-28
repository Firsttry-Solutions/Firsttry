/** R76G: a seeded installation (collection run, campaign, decision, approval) and the real export path (registered keys -> real ZIP bytes) for the signed-export and cross-feature tests. */
import { invokeWithPause } from '../../../src/gadget-ui/src/components/ExportAction';
import { expect } from 'vitest';
import { webcrypto } from 'node:crypto';
import { makeAcceptance, CLOUD_A, type Acceptance } from './acceptanceWorld.mts';
import { customSpec } from '../scale/index.mts';
import { TEMPLATE, createReq } from '../../domain/enterprise/runtimeC/harness.mts';
import { request } from '../enterprise/runtime.mts';
import { assembleExport } from '../../../src/domain/enterprise/reporting/exportAssembler';
import { makeDeterministicZip } from '../../../src/zip/deterministicZip';
import { canonicalJson as packCanon, sha256 } from '../../../src/export/evidencePack';
import { legacyizeAssignedItems } from '../legacyAssigneeR77.mts';

const DAY = 86_400_000;
export const iso = (ms: number) => new Date(ms).toISOString();
export const hasher = { sha256Hex: async (b: Uint8Array) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
export const who = (n: string) => ({ accountId: `SYN_${n}` });
export interface RigWorld { a: Acceptance; runRef: string; campaignId: string; itemId: string; /** the exact body of the seeding decision request (for replay tests) */ decisionBody: Record<string, unknown> }

export async function seedExportWorld(tag: string, name: string, opts: { signedExport?: 'ON' | 'OFF'; auditors?: 'ON' | 'OFF'; signing?: Parameters<typeof makeAcceptance>[0] extends infer O ? (O extends { signing?: infer S } ? S : never) : never; extra?: Parameters<typeof makeAcceptance>[0] } = {}): Promise<RigWorld> {
  const a = makeAcceptance({ identity: 'ON', ...(opts.signedExport ? { signedExport: opts.signedExport } : {}), ...(opts.auditors ? { auditors: opts.auditors } : {}), ...(opts.signing ? { signing: opts.signing } : {}), ...(opts.extra ?? {}), tenant: customSpec('small', { name, users: 40, projects: 6, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) as never });
  const collect = async (req: string) => { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who('admin')); if (r?.data?.job?.terminal) break; await a.rt.world.advance(30_000); } expect(r.data.job.state, JSON.stringify(r).slice(0, 300)).toBe('COMMITTED'); return r.data.job.jobId as string; };
  const run = await collect(`${tag}-collect-0001`);
  expect(await a.call('ft_campCreateTemplate_v1', { template: TEMPLATE }, who('admin'))).toMatchObject({ ok: true });
  const c = await a.call('ft_campCreateCampaign_v1', createReq(), who('admin')); expect(c, JSON.stringify(c).slice(0, 300)).toMatchObject({ ok: true });
  const campaignId = c.data.result.campaignId as string;
  expect(await a.call('ft_campTransition_v1', { campaignId, toStatus: 'ACTIVE', reasonCode: 'ACTIVATED', requestId: `${tag}-activate-1`, expectedVersion: 1 }, who('admin'))).toMatchObject({ ok: true });
  const cg = await a.call('ft_campGet_v1', { campaignId }, who('admin'));
  const items = (await a.call('ft_campListItems_v1', { campaignId, limit: 100 }, who('admin'))).data.items as any[];
  const item = items.find((i) => i.itemType === 'FINDING_ON_PROJECT' && i.evidenceSupport.findingId === 'PUBLIC_PROJECT_ACCESS'); expect(item).toBeTruthy();
  const itemId = item.itemId as string, projectId = item.projectId as string;
  expect(await a.call('ft_campAssign_v1', { campaignId, requestId: `${tag}-assign-8001`, assignments: [{ itemId, assignee: { kind: 'ACTOR', accountId: 'SYN_reviewer' }, expectedSeq: 1 }] }, who('admin'))).toMatchObject({ ok: true });
  await legacyizeAssignedItems(a.rt.kv as any, (rid: string) => (a.deps.attribution!(CLOUD_A) as any).getLink(rid, 'assignee'));   // explicit legacy-residual scenario: the pre-R76F plain-ACTOR stored form
  a.loseKeyedProvider();   // R77: legacy plain-ACTOR assignee stored, keyed provider unavailable afterwards (the documented legacy-residual scenario of the erasure/export suites)
  const versions = new Map<string, number>(); let n = 0;
  const g = async (key: string, who_: string, payload: Record<string, unknown>) => { const body = { expectedHeadVersion: versions.get(itemId) ?? 0, idempotencyKey: `${tag}-${++n}-${key}`, ...payload }; const r = await a.call(key, body, who(who_)); if (r?.ok && r.data?.headVersion !== undefined) versions.set(itemId, r.data.headVersion); return r; };
  const base = { reviewItemId: itemId, findingId: 'PUBLIC_PROJECT_ACCESS', projectId, expectedEvidenceContentHash: cg.data.evidence.contentHash };
  const d1 = await g('ft_recordDecision_v1', 'reviewer', { ...base, outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', proposedExpiresAtUtc: iso(a.rt.ports.clock.nowMs() + 60 * DAY) }); expect(d1.ok, JSON.stringify(d1).slice(0, 300)).toBe(true);
  const decisionBody = { expectedHeadVersion: 0, idempotencyKey: `${tag}-3-ft_recordDecision_v1`, ...base, outcome: 'ACCEPT_RISK', justification: 'Documented business need until the migration finishes.', proposedExpiresAtUtc: iso(a.rt.ports.clock.nowMs() + 60 * DAY) } as Record<string, unknown>;
  const ap = await g('ft_recordApproval_v1', 'approver', { subjectKind: 'ITEM', subjectId: itemId, targetRecordId: d1.data.primaryRecordId, targetContentHash: d1.data.primaryContentHash, outcome: 'APPROVED' }); expect(ap.ok, JSON.stringify(ap).slice(0, 300)).toBe(true);
  return { a, runRef: run, campaignId, itemId, decisionBody };
}

export async function exportBytes(w: Pick<RigWorld, 'a' | 'runRef'>, who_: { accountId?: string; license?: unknown; key?: [string, string]; onPage?: (i: number) => Promise<void> } = {}) {
  const { a, runRef } = w; const acct = who_.accountId ?? 'SYN_admin_0001'; const [openKey, pageKey] = who_.key ?? ['ft_exportOpen_v1', 'ft_exportPage_v1'];
  const pauseState = { pauses: 0 };
  const callKey = async (key: string, payload: Record<string, unknown>) => {
    const req = request({ payload, accountId: acct, ...('license' in who_ ? { license: who_.license } : {}) });
    // Item 7: the SAME bounded, visible retry the gadget uses (invokeWithPause), on the virtual clock
    const pauseEnv = { sleep: async (ms: number) => { await a.rt.world.advance(ms); }, now: () => a.rt.world.clock.now(), state: pauseState };
    return invokeWithPause(async () => { const r = await a.rt.world.runUi(() => a.defs[key](req), { limitMs: 25_000 }); if (r.status !== 'COMPLETED') throw new Error(`INVOCATION_${r.status}`); return r.value as any; }, key, payload, pauseEnv);
  };
  const open = await callKey(openKey, { runRef });
  if (!open.ok) return { open, out: null as any, zip: null as Buffer | null };
  const out: any = await assembleExport({ plan: open.data, hasher, fetchPage: async (q: { planHash: string; pageIndex: number }) => { if (who_.onPage) await who_.onPage(q.pageIndex); const r = await callKey(pageKey, { runRef, planHash: q.planHash, pageIndex: q.pageIndex }); return r.ok ? { ok: true, data: r.data } : { ok: false, code: r.code, message: r.message }; } });
  return { open, out, zip: out.status === 'COMPLETE' ? Buffer.from(out.zip) : null };
}

export const rezip = (files: Record<string, Buffer | string>) => Buffer.from(makeDeterministicZip(Object.keys(files).map((path) => ({ path, bytes: Buffer.from(files[path] as any) }))));
export { packCanon, sha256 };
