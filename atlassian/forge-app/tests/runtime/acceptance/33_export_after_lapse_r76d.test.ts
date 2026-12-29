/**
 * R76d / owner directive: export and independent verification of EXISTING legitimately generated evidence (pack format 5, incl. remediation history) work regardless of paid entitlement; export never starts paid work.
 * Real registry, real guard, real reporting handlers over a committed run. Counts Jira calls, queue pushes and KVS writes across every export call.
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { webcrypto } from 'node:crypto';

const hasher = { sha256Hex: async (b: Uint8Array) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };
const STATES: Array<[string, unknown, boolean]> = [['active', LICENSE.active, true], ['trial', LICENSE.trial, true], ['expired', LICENSE.expired, true], ['cancelled/inactive', LICENSE.inactive, true], ['malformed', LICENSE.malformed, true], ['unknown (active flag missing)', { isEvaluation: false }, true], ['never licensed (absent)', undefined, true]];

async function exportAll(a: any, runRef: string, license: unknown, who: Record<string, unknown> = {}) {
  const open = await a.call('ft_exportOpen_v1', { runRef }, { ...who, license });
  if (!open.ok) return { open } as { open: any; out?: any };
  const { assembleExport } = await import('../../../src/domain/enterprise/reporting/exportAssembler');
  const out: any = await assembleExport({ plan: open.data.plan ?? open.data, hasher, fetchPage: async (q: { planHash: string; pageIndex: number }) => { const r = await a.call('ft_exportPage_v1', { runRef, planHash: q.planHash, pageIndex: q.pageIndex }, { ...who, license }); return r.ok ? { ok: true, data: r.data } : { ok: false, code: r.code ?? r.status ?? 'ERR', message: r.reason ?? '' }; } } as never);
  return { open, out };
}

// Changed assertion, item 1: an export now claims its storage-read units from the installation ledger (READ_BUDGET family), which is a write of that ledger key. Every other write stays forbidden.
const onlyReadLedger = (o: { keys: string[] }): boolean => o.keys.length > 0 && o.keys.every((k) => k.startsWith('ft:gov:v1:rbud:'));
describe('export of existing evidence after a lapse', () => {
  it.each(STATES)('%s: the verifiable pack exports (free floor in EVERY state, never-licensed included: R76 final closure), verifies offline, and export performs ZERO Jira calls, queue pushes and writes', async (_n, lic, allowed) => {
    const a = makeAcceptance({ identity: 'ON' });
    const r = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0102' }); const runRef = r.data.job.jobId;   // collected while licensed (free floor anyway)
    const jira0 = a.rt.world.meter.jira.calls, push0 = a.rt.world.meter.queue.pushes, w0 = a.rt.world.meter.writeOps().filter((o) => !onlyReadLedger(o)).length;
    const { open, out } = await exportAll(a, runRef, lic);
    if (!allowed) { expect(open).toMatchObject({ ok: false, status: 'LICENSE_REQUIRED', licenceCode: 'LICENSE_REQUIRED' }); }
    else {
      expect(open, JSON.stringify(open).slice(0, 300)).toMatchObject({ ok: true }); expect(out.status).toBe('COMPLETE');
      process.env.FT_VERIFY_NO_MAIN = '1'; const mod: any = await import('../../../tools/verify_evidence_pack.mjs'); const v = mod.verifyPack(Buffer.from(out.zip));
      expect(v.ok ?? v.valid ?? v.status, JSON.stringify(v).slice(0, 200)).toBeTruthy();
    }
    expect(a.rt.world.meter.jira.calls - jira0).toBe(0); expect(a.rt.world.meter.queue.pushes - push0).toBe(0); expect(a.rt.world.meter.writeOps().filter((o) => !onlyReadLedger(o)).length - w0, 'the export writes nothing except the installation read ledger').toBe(0);
  }, 120000);
  it('stale evidence of an active licence: exports (resolver path with a stale freshness port); new paid work in the same state is refused', async () => {
    const a = makeAcceptance({ identity: 'ON' }); const r = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0103' });
    const base = a.deps.license; (a.deps as { license: unknown }).license = { read: (r: unknown) => base.read(r), evidence: (r: any) => ({ raw: base.read(r), status: 'STALE', source: 'INSTALLATION_OBSERVATION', observedAtMs: null, anomalies: [] }) };
    expect((await a.call('ft_exportOpen_v1', { runRef: r.data.job.jobId })).ok).toBe(true);
    expect(await a.call('ft_campCreateTemplate_v1', {})).toMatchObject({ ok: false, licenceCode: 'LICENCE_STALE' });
  }, 120000);
  it('after permission revocation (not an administrator) the export is refused whatever the licence: the lapse rule never widens who may export', async () => {
    const a = makeAcceptance({ identity: 'ON' }); const r = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'acc-req-0104' });
    a.transport.script = 'NOT_ADMIN';
    for (const [, lic] of STATES) expect(await a.call('ft_exportOpen_v1', { runRef: r.data.job.jobId }, { license: lic }), String(lic)).toMatchObject({ ok: false, status: 'FORBIDDEN' });
  }, 120000);
  it('installation isolation: another installation\'s run reference is not exportable even with an expired licence', async () => {
    const a = makeAcceptance({ identity: 'ON' });
    const out = await a.call('ft_exportOpen_v1', { runRef: 'ft:snapshot:governance:99999999999' }, { license: LICENSE.expired });
    expect(out.ok).toBe(false); expect(out.status).not.toBe('LICENSE_REQUIRED');
  });
});
