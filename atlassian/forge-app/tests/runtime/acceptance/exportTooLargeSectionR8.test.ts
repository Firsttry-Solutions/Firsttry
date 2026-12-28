/** When the two runs of a chosen comparison need more storage units than one minute allows, the section is declared ABSENT with the sentence 'Comparison with the previous run: not included…' (never read half, never silently missing). */
import { describe, it, expect, vi } from 'vitest';
import { COMPARISON_NOT_INCLUDED } from '../../../src/domain/enterprise/reporting/comparisonNotice';
vi.mock('../../../src/domain/enterprise/collection/policy', async (orig) => { const m: any = await orig(); return { ...m, COLLECTION_POLICY: Object.defineProperty({ ...m.COLLECTION_POLICY }, 'kvReadBudgetPerMinute', { get: () => (globalThis as any).__R8_BUDGET ?? m.COLLECTION_POLICY.kvReadBudgetPerMinute }) }; });
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';

const who = { accountId: 'SYN_admin' };
async function full(a: any, req: string) { let r: any; for (let i = 0; i < 80; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) return r.data.job.jobId as string; await a.rt.world.advance(Math.max(1000, (r?.data?.job?.resumeAfterMs ?? 0) - a.rt.world.clock.now() + 1000)); } throw new Error('not terminal'); }
describe('comparison too large for one export', () => {
  it('is declared as the reason of the chosen drift section when its two runs cannot be read within one minute', async () => {
    process.env.FT_VERIFY_NO_MAIN = '1'; const mod: any = await import('../../../tools/verify_evidence_pack.mjs');
    const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'drift-big', users: 30, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
    await full(a, 'dz-req-00001'); await a.rt.world.advance(25 * 3_600_000); const run2 = await full(a, 'dz-req-00002');
    (globalThis as any).__R8_BUDGET = 5;   // from here one minute allows 5 units, below the 10 the two runs need (a piece read claims at most 24)
    await a.call('ft_reportSettings_v1', { action: 'SET', expectedSeq: 0, driftEvidenceInPack: true }, who);
    const open = await a.call('ft_exportOpen_v1', { runRef: run2 }); expect(open.ok, JSON.stringify(open).slice(0, 300)).toBe(true);
    const plan = open.data.plan ?? open.data;
    const { assembleExport } = await import('../../../src/domain/enterprise/reporting/exportAssembler'); const { webcrypto } = await import('node:crypto');
    const hasher = { sha256Hex: async (b: Uint8Array) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
    let out: any; for (let i = 0; i < 100; i++) { out = await assembleExport({ plan, hasher, fetchPage: async (q: { planHash: string; pageIndex: number }) => { for (let t = 0; t < 100; t++) { const res = await a.call('ft_exportPage_v1', { runRef: run2, planHash: q.planHash, pageIndex: q.pageIndex }); if (res.ok) return { ok: true, data: res.data }; if (res.code === 'KV_READ_BUDGET') { await a.rt.world.advance(Math.max(1000, res.resumeAfterMs - a.rt.world.clock.now() + 1000)); continue; } return { ok: false, code: res.code ?? res.status } as any; } return { ok: false, code: 'GAVE_UP' } as any; } } as never); break; }
    expect(out.status, JSON.stringify(out).slice(0, 300)).toBe('COMPLETE');
    const cm = JSON.parse(Buffer.from(mod.readZip(Buffer.from(out.zip)).entries.get('coverage-manifest.json')).toString());
    expect(cm.sections.find((s: any) => s.id === 'driftEvidence')).toMatchObject({ status: 'ABSENT', reason: COMPARISON_NOT_INCLUDED });
  }, 300000);
});
