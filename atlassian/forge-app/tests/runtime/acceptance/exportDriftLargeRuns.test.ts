/**
 * An export that includes drift evidence must never livelock on a pause that cannot end. Two runs of about 4.3 MB or 6 MB of stored pieces are collected,
 * drift evidence is chosen, and the export is driven through the real keys with the gadget's own bounded pause retry on the virtual clock.
 * The export must finish; the drift section is either PRESENT or declared ABSENT with EXPORT_READ_TOO_LARGE; the platform refuses no read.
 */
import { describe, it, expect } from 'vitest';
import { webcrypto } from 'node:crypto';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { invokeWithPause } from '../../../src/gadget-ui/src/components/ExportAction';

const who = { accountId: 'SYN_admin' };
const PROJECTS = 600;
function world(totalMb: number, name: string) {
  const N = Math.max(1, Math.round((totalMb * 1024 * 1024) / PROJECTS / 520)), L = 1000;   // one actor is about 520 stored bytes
  const firstRole = new Map<string, string>();
  const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('large', { name, users: 60, projects: PROJECTS, hiddenFromApp: 0, schemes: 5, shortPageRate: 0 } as any), sizeClass: 'large' } as never);
  const jira = a.rt.world.jira as any; const orig = jira.asUser.bind(jira);
  jira.asUser = () => { const c = orig(); return { requestJira: async (route: string, ...rest: unknown[]) => {
    const res = await c.requestJira(route, ...rest); if (!/project\/[^/]+\/role\/\d+/.test(String(route)) || res.status !== 200) return res;
    const mm = /project\/([^/]+)\/role\/(\d+)/.exec(String(route)) as RegExpExecArray; if (!firstRole.has(mm[1])) firstRole.set(mm[1], mm[2]); if (firstRole.get(mm[1]) !== mm[2]) return res;
    const body = await res.json(); body.actors = Array.from({ length: N }, (_, i) => ({ type: 'atlassian-group-role-actor', displayName: 'g', actorGroup: { displayName: `${i}`.padStart(4, '0') + 'é'.repeat(L / 2) } }));
    return { ...res, json: async () => body, text: async () => JSON.stringify(body) };
  } }; };
  return a;
}
async function collect(a: any, req: string): Promise<string> {
  for (let i = 0; i < 4000; i++) {
    const r = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'FULL' }, who);
    if (r?.data?.job?.terminal) return r.data.job.jobId as string;
    const resume = r?.data?.job?.resumeAfterMs as number | null | undefined; await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 2_000);
  }
  throw new Error('not terminal');
}
const hasher = { sha256Hex: async (b: Uint8Array) => Buffer.from(await webcrypto.subtle.digest('SHA-256', b)).toString('hex') };

describe('drift evidence in an export of large runs', () => {
  for (const mb of [0.3, 0.6, 1, 4.3, 6]) it(`two runs of ${mb} MB: the export completes with the drift section PRESENT or ABSENT (EXPORT_READ_TOO_LARGE), or is refused by name when the run itself is too large for a minute; never an endless pause`, async () => {
    process.env.FT_VERIFY_NO_MAIN = '1'; const mod: any = await import('../../../tools/verify_evidence_pack.mjs');
    const a = world(mb, `d52-${mb}`); await collect(a, `d52-${mb}-0001`); await a.rt.world.advance(25 * 3_600_000); const run2 = await collect(a, `d52-${mb}-0002`);
    expect(await a.call('ft_reportSettings_v1', { action: 'SET', expectedSeq: 0, driftEvidenceInPack: true }, who)).toMatchObject({ ok: true });
    const pauses = { pauses: 0 }; const env = { sleep: async (ms: number) => { await a.rt.world.advance(ms); }, now: () => a.rt.world.clock.now(), state: pauses };
    const call = (key: string, payload: Record<string, unknown>) => invokeWithPause(async () => a.call(key, payload, who), key, payload, env);
    await a.rt.world.advance(61_000); const open: any = await call('ft_exportOpen_v1', { runRef: run2 });  expect(pauses.pauses, 'never the endless pause').toBeLessThan(3);
    if (!open.ok) { expect(mb, 'only the 6 MB runs are too large for the export itself').toBeGreaterThanOrEqual(6); expect(open.code, JSON.stringify(open).slice(0, 300)).toBe('EXPORT_READ_TOO_LARGE'); expect(a.rt.world.meter.kvs.refusedReads, 'the platform refused no read').toBe(0); return; }   // too large for one minute: refused by name, once
    const plan = open.data.plan ?? open.data; const { assembleExport } = await import('../../../src/domain/enterprise/reporting/exportAssembler');
    const out: any = await assembleExport({ plan, hasher, fetchPage: async (q: { planHash: string; pageIndex: number }) => { await a.rt.world.advance(61_000); const res: any = await call('ft_exportPage_v1', { runRef: run2, planHash: q.planHash, pageIndex: q.pageIndex }); return res.ok ? { ok: true, data: res.data } : { ok: false, code: res.code ?? res.status } as any; } } as never);
    expect(out.status, `${out.status} ${out.code} pauses=${pauses.pauses}`).toBe('COMPLETE');
    const cm = JSON.parse(Buffer.from(mod.readZip(Buffer.from(out.zip)).entries.get('coverage-manifest.json')).toString());
    const d = cm.sections.find((s: any) => s.id === 'driftEvidence'); expect(d, 'the chosen section is declared').toBeDefined();
    if (mb >= 4.3) expect(d, 'at 4.3 MB per run the section is named, not retried').toMatchObject({ status: 'ABSENT', reason: 'EXPORT_READ_TOO_LARGE' }); else if (d.status === 'ABSENT') expect(d.reason).toBe('EXPORT_READ_TOO_LARGE'); else expect(d.status).toBe('PRESENT');
    // The omission is stated to the person too: the outcome of the export carries it and the screen text says the pack is NOT complete.
    const { omissionsOf, omissionNotice } = await import('../../../src/gadget-ui/src/components/ExportAction');
    const om = omissionsOf(out.coverageManifest); const notice = omissionNotice(om);
    if (d.status === 'PRESENT') { expect(om.find((x: any) => x.id === 'driftEvidence')).toBeUndefined(); } else { expect(om.find((x: any) => x.id === 'driftEvidence'), JSON.stringify(om)).toMatchObject({ status: 'ABSENT', reason: 'EXPORT_READ_TOO_LARGE' }); expect(notice).toMatch(/NOT complete/); expect(notice).toMatch(/driftEvidence/); expect(notice).toMatch(/EXPORT_READ_TOO_LARGE/); }
    expect(a.rt.world.meter.kvs.refusedReads, 'the platform refused no read').toBe(0);
    expect(mod.verifyPack(Buffer.from(out.zip)).ok).toBe(true);
  }, 900_000);
});
