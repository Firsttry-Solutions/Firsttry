/** A section the owner chose (drift evidence) that cannot be built is declared ABSENT with a reason in the signed coverage manifest; it never silently vanishes. Synthetic platform only. */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';

const who = { accountId: 'SYN_admin' };
async function full(a: any, req: string) { let r: any; for (let i = 0; i < 60; i++) { r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who); if (r?.data?.job?.terminal) return r.data.job.jobId as string; await a.rt.world.advance(Math.max(1000, (r?.data?.job?.resumeAfterMs ?? 0) - a.rt.world.clock.now() + 1000)); } throw new Error('not terminal'); }
async function exportPack(a: any, runRef: string): Promise<Buffer> {
  const open = await a.call('ft_exportOpen_v1', { runRef }); expect(open.ok, JSON.stringify(open).slice(0, 300)).toBe(true); const plan = open.data.plan ?? open.data;
  const { assembleExport } = await import('../../../src/domain/enterprise/reporting/exportAssembler'); const { webcrypto } = await import('node:crypto');
  const hasher = { sha256Hex: async (b: Uint8Array) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
  const out: any = await assembleExport({ plan, hasher, fetchPage: async (q: { planHash: string; pageIndex: number }) => { const res = await a.call('ft_exportPage_v1', { runRef, planHash: q.planHash, pageIndex: q.pageIndex }); return res.ok ? { ok: true, data: res.data } : { ok: false, code: res.code ?? res.status } as any; } } as never);
  expect(out.status, JSON.stringify(out).slice(0, 300)).toBe('COMPLETE'); return Buffer.from(out.zip);
}
const sections = (mod: any, zip: Buffer) => JSON.parse(Buffer.from(mod.readZip(zip).entries.get('coverage-manifest.json')).toString()).sections as Array<{ id: string; status: string; reason: string }>;

describe('chosen sections are never silently dropped from a signed export', () => {
  it('drift evidence chosen with no earlier run: the pack carries no driftEvidence, the signed manifest declares it ABSENT with the reason, and the verifier accepts the pack', async () => {
    process.env.FT_VERIFY_NO_MAIN = '1'; const mod: any = await import('../../../tools/verify_evidence_pack.mjs');
    const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'drift-abs', users: 30, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
    const run1 = await full(a, 'dx-req-00001');
    expect(await a.call('ft_reportSettings_v1', { action: 'SET', expectedSeq: 0, driftEvidenceInPack: true }, who)).toMatchObject({ ok: true, data: { status: 'APPLIED' } });
    const pack = await exportPack(a, run1); const v = mod.verifyPack(pack); expect(v.ok, v.failures.join()).toBe(true);
    const ent = JSON.parse(Buffer.from(mod.readZip(pack).entries.get('enterprise.json')).toString()); expect(ent.driftEvidence).toBeUndefined();
    expect(sections(mod, pack).find((s) => s.id === 'driftEvidence')).toMatchObject({ status: 'ABSENT', reason: 'DRIFT_NO_EARLIER_RUN_OF_SAME_CONTEXT' });
  }, 300000);
  it('drift evidence not chosen: no declaration; chosen with two runs: PRESENT and declared', async () => {
    process.env.FT_VERIFY_NO_MAIN = '1'; const mod: any = await import('../../../tools/verify_evidence_pack.mjs');
    const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'drift-pres', users: 30, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
    await full(a, 'dy-req-00001'); await a.rt.world.advance(25 * 3_600_000); const run2 = await full(a, 'dy-req-00002');
    const off = await exportPack(a, run2); expect(sections(mod, off).some((s) => s.id === 'driftEvidence')).toBe(false);
    await a.call('ft_reportSettings_v1', { action: 'SET', expectedSeq: 0, driftEvidenceInPack: true }, who);
    const on = await exportPack(a, run2); const v = mod.verifyPack(on); expect(v.ok, v.failures.join()).toBe(true);
    expect(sections(mod, on).find((s) => s.id === 'driftEvidence')).toMatchObject({ status: 'PRESENT' });
  }, 300000);
  it('item 4: coverage.csv, report.pdf and evidence.json carry the basis, the read times and the paging disclosure, and the offline verifier regenerates them', async () => {
    process.env.FT_VERIFY_NO_MAIN = '1'; const mod: any = await import('../../../tools/verify_evidence_pack.mjs');
    const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('small', { name: 'basis-pack', users: 30, projects: 4, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) as never });
    const run = await full(a, 'bx-req-00001'); const pack = await exportPack(a, run); const v = mod.verifyPack(pack); expect(v.ok, v.failures.join()).toBe(true);
    const entries = mod.readZip(pack).entries; const csv = Buffer.from(entries.get('coverage.csv')).toString();
    expect(csv).toMatch(/Basis: ALL_PAGES_READ_NO_SHIFT_SEEN\. Read from \S+Z to \S+Z\. Accounts added or removed while the pages were read cannot be excluded\./);
    const ev = JSON.parse(Buffer.from(entries.get('evidence.json')).toString()); expect(ev.collection.coverage.accounts.summary).toContain('cannot be excluded');
    expect(Buffer.from(entries.get('report.pdf')).toString('latin1')).toContain('cannot be excluded');
  }, 300000);
});
