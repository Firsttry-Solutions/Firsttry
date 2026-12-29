/**
 * The comparison with the previous run in an export. The export is driven by the gadget's own runExport (its own bounded pause retry on the virtual clock; this test adds NO waits).
 * Runs of 0.3 to 4.3 MB: the comparison is PRESENT, the verifier accepts the pack and one changed byte fails it. Without the comparison, runs up to 6.4 MB export, not slower than the
 * reference measured at the accepted frozen commit. Two runs too large to compare in one export: the pack and the screen say so in words (not a code), before the download.
 * Two exports at once only pause. The platform refuses no read.
 */
import { describe, it, expect } from 'vitest';
import { webcrypto } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../support/scale/index.mts';
import { runExport } from '../../../src/gadget-ui/src/components/ExportAction';

const who = { accountId: 'SYN_admin' };
const PROJECTS = 600;
function world(totalMb: number, name: string) {
  const N = Math.max(1, Math.round((totalMb * 1024 * 1024 - 332_000) / 64_200)), L = 100;   // measured: about 332 KB of stored pieces for the world itself plus 64 KB for each group actor per project (group names of 54 characters, the comparison accepts far longer ones)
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


const COMPARISON_NOT_INCLUDED = 'Comparison with the previous run: not included. The two runs are too large to compare in one export. This does not mean that nothing changed.';
async function twoRuns(mb: number, drift: boolean) {
  const a = world(mb, `cmp-${mb}-${drift ? 'on' : 'off'}`); await collect(a, `cmp-${mb}-0001`); await a.rt.world.advance(25 * 3_600_000); const run2 = await collect(a, `cmp-${mb}-0002`);
  if (drift) expect(await a.call('ft_reportSettings_v1', { action: 'SET', expectedSeq: 0, driftEvidenceInPack: true }, who)).toMatchObject({ ok: true });
  return { a, run2 };
}
async function exportOf(a: any, runRef: string, progress: string[] = []) {
  const sleeps = { n: 0, ms: 0 };
  const out = await runExport({ invoke: async (k, p) => a.call(k, p, who), runRef, hasher, onProgress: (t) => { progress.push(t); },
    sleep: async (ms: number) => { sleeps.n++; sleeps.ms += ms; await a.rt.world.advance(ms); }, now: () => a.rt.world.clock.now() });
  return { out, sleeps };
}
const manifestOf = (mod: any, zip: Uint8Array) => JSON.parse(Buffer.from(mod.readZip(Buffer.from(zip)).entries.get('coverage-manifest.json')).toString());
const verifier = async () => { process.env.FT_VERIFY_NO_MAIN = '1'; return (await import('../../../tools/verify_evidence_pack.mjs')) as any; };
// Reference measured at the accepted frozen commit (712503fad) with this very test body (comparison off): virtual milliseconds of the whole export and storage-read units used.
// At 2.2 MB the frozen commit cannot export at all (stops at page 8 with a platform error), so there is nothing to compare with. The one pause allowed on top is the price of proving
// every stored piece present when the export is opened by READING it once (the frozen commit listed the keys, unclaimed, which reads values the ledger never sees).
const REFERENCE_WITHOUT_COMPARISON: Record<string, { ms: number; units: number } | null> = { '2.2': null, '4.3': { ms: 676_170, units: 47_315 }, '6.4': { ms: 2_019_554, units: 133_932 } };
const ONE_PAUSE_MS = 61_000;

describe('the comparison with the previous run in an export of large runs', () => {
  for (const mb of [0.3, 0.7, 1.1, 2.2, 4.3]) it(`two runs of ${mb} MB: the comparison is PRESENT, the pack verifies and one changed byte fails it`, async () => {
    const mod = await verifier(); const { a, run2 } = await twoRuns(mb, true);
    const { out, sleeps } = await exportOf(a, run2);
    expect(out.ok, out.ok ? '' : JSON.stringify(out)).toBe(true); if (!out.ok) return;
    const d = manifestOf(mod, out.bytes).sections.find((s: any) => s.id === 'driftEvidence');
    expect(d, `pauses=${sleeps.n} ${JSON.stringify(d)}`).toMatchObject({ status: 'PRESENT' });
    expect(out.omitted.find((x) => x.id === 'driftEvidence')).toBeUndefined();
    expect(a.rt.world.meter.kvs.refusedReads, 'the platform refused no read').toBe(0);
    expect(mod.verifyPack(Buffer.from(out.bytes)).ok).toBe(true);
    const entries = [...mod.readZip(Buffer.from(out.bytes)).entries.entries()].map(([path, bytes]: [string, Uint8Array]) => ({ path, bytes: Buffer.from(bytes) }));
    const target = entries.find((e: any) => e.path === 'enterprise.json')!; const at = target.bytes.indexOf(Buffer.from('"driftEvidence"', 'utf8')); expect(at, 'the comparison is inside enterprise.json').toBeGreaterThan(0); target.bytes[at + 20] ^= 0x01;
    const bad = Buffer.from((await import('../../../src/zip/deterministicZip')).makeDeterministicZip(entries));
    expect(mod.verifyPack(bad).ok, 'one changed byte').toBe(false);
  }, 900_000);
  for (const mb of [2.2, 4.3, 6.4]) it(`two runs of ${mb} MB, comparison switched off: the export completes, the platform refuses no read, and it is not slower than the frozen commit`, async () => {
    const { a, run2 } = await twoRuns(mb, false); const t0 = a.rt.world.clock.now(), u0 = a.rt.world.meter.kvs.readUnits;
    const { out } = await exportOf(a, run2);
    expect(out.ok, out.ok ? '' : JSON.stringify(out)).toBe(true);
    const ms = a.rt.world.clock.now() - t0, units = a.rt.world.meter.kvs.readUnits - u0;
    if (process.env.CMP_REF_OUT) appendFileSync(process.env.CMP_REF_OUT, `${mb} ms=${ms} units=${units}\n`);
    expect(a.rt.world.meter.kvs.refusedReads).toBe(0);
    const ref = REFERENCE_WITHOUT_COMPARISON[String(mb)]; if (ref) { expect(ms, `virtual ms (reference ${ref.ms})`).toBeLessThanOrEqual(ref.ms + ONE_PAUSE_MS); expect(units, `read units (reference ${ref.units})`).toBeLessThanOrEqual(ref.units); }
  }, 900_000);
  it('two runs of 6.4 MB with the comparison chosen: not included, said in words in the coverage manifest, README, report and on screen BEFORE the download; the pack verifies', async () => {
    const mod = await verifier(); const { a, run2 } = await twoRuns(6.4, true); const progress: string[] = [];
    const { out } = await exportOf(a, run2, progress);
    expect(out.ok, out.ok ? '' : JSON.stringify(out)).toBe(true); if (!out.ok) return;
    const zip = mod.readZip(Buffer.from(out.bytes)); const d = manifestOf(mod, out.bytes).sections.find((s: any) => s.id === 'driftEvidence');
    expect(d, JSON.stringify(d)).toMatchObject({ status: 'ABSENT', reason: COMPARISON_NOT_INCLUDED });
    expect(Buffer.from(zip.entries.get('README.txt')).toString()).toContain(COMPARISON_NOT_INCLUDED);
    expect(Buffer.from(zip.entries.get('report.pdf')).toString('latin1')).toContain('Comparison with the previous run: not included.');
    expect(out.omitted.find((x) => x.id === 'driftEvidence')?.reason).toBe(COMPARISON_NOT_INCLUDED);
    expect(progress.some((t) => t.includes(COMPARISON_NOT_INCLUDED)), 'said before the download (progress text)').toBe(true);
    expect(a.rt.world.meter.kvs.refusedReads).toBe(0); expect(mod.verifyPack(Buffer.from(out.bytes)).ok).toBe(true);
  }, 900_000);
  it('two exports at once only pause: both complete, the platform refuses no read', async () => {
    const { a, run2 } = await twoRuns(1.1, true);
    const [x, y] = await Promise.all([exportOf(a, run2), exportOf(a, run2)]);
    expect(x.out.ok, x.out.ok ? '' : JSON.stringify(x.out)).toBe(true); expect(y.out.ok, y.out.ok ? '' : JSON.stringify(y.out)).toBe(true);
    expect(a.rt.world.meter.kvs.refusedReads).toBe(0);
  }, 900_000);
});
