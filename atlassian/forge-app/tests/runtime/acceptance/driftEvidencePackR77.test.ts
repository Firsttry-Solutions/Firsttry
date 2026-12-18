/** R77 D05: over two REAL committed deep runs of a synthetic tenant, the opt-in report option puts driftEvidence into the exported pack and the offline verifier recomputes it. Synthetic platform only (not hosted proof). */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';

const who = { accountId: 'SYN_admin' };
async function full(a: any, req: string) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) return r.data.job.jobId as string; await a.rt.world.advance(30_000); } throw new Error('collection did not finish ' + JSON.stringify(r).slice(0, 300)); }
async function exportPack(a: any, runRef: string): Promise<Buffer> {
  const open = await a.call('ft_exportOpen_v1', { runRef }); expect(open.ok, JSON.stringify(open).slice(0, 300)).toBe(true); const plan = open.data.plan ?? open.data;
  const { assembleExport } = await import('../../../src/domain/enterprise/reporting/exportAssembler'); const { webcrypto } = await import('node:crypto');
  const hasher = { sha256Hex: async (b: Uint8Array) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
  const out: any = await assembleExport({ plan, hasher, fetchPage: async (q: { planHash: string; pageIndex: number }) => { const res = await a.call('ft_exportPage_v1', { runRef, planHash: q.planHash, pageIndex: q.pageIndex }); return res.ok ? { ok: true, data: res.data } : { ok: false, code: res.code ?? 'ERR', message: res.message } as never; } });
  expect(out.status, JSON.stringify(out).slice(0, 300)).toBe('COMPLETE'); return Buffer.from(out.zip);
}
describe('driftEvidence in a real exported pack', () => {
  it('default: no section; opted in: the section is present, verifies RECOMPUTED_MATCH; no person data is carried', async () => {
    process.env.FT_VERIFY_NO_MAIN = '1'; const mod: any = await import('../../../tools/verify_evidence_pack.mjs');
    const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'drift-ev', users: 30, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
    const run1 = await full(a, 'de-req-00001'); await a.rt.world.advance(25 * 3_600_000); const run2 = await full(a, 'de-req-00002');
    const off = await exportPack(a, run2); const entOff = JSON.parse(Buffer.from(mod.readZip(off).entries.get('enterprise.json')).toString()); expect(entOff.driftEvidence).toBeUndefined(); expect(mod.verifyPack(off).ok).toBe(true);
    expect(await a.call('ft_reportSettings_v1', { action: 'SET', expectedSeq: 0, driftEvidenceInPack: true }, who)).toMatchObject({ ok: true, data: { status: 'APPLIED' } });
    const on = await exportPack(a, run2); const v = mod.verifyPack(on); expect(v.ok, v.failures.join()).toBe(true);
    const ent = JSON.parse(Buffer.from(mod.readZip(on).entries.get('enterprise.json')).toString());
    expect(ent.driftEvidence, 'run ' + run1).toBeDefined(); expect(ent.driftEvidence.older.ref.snapshotId).not.toBe(ent.driftEvidence.newer.ref.snapshotId);
    expect(v.statuses.drift).toMatchObject({ status: 'RECOMPUTED_MATCH', boundToStoredRuns: false }); expect(['COMPARED', 'NOT_COMPARABLE']).toContain(v.statuses.drift.comparison);
    expect(JSON.stringify(ent.driftEvidence)).not.toMatch(/SYN_|accountId/);
  }, 300000);
});
