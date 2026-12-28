/** Hostile storage tests for content-addressed chunks, through the PRODUCTION reader (chunkReaderOver) and verifier (verifyManifestAsync). */
import { describe, it, expect } from 'vitest';
import { makeRuntime } from './support/runtimeRig.mts';
import { customSpec } from '../../../support/scale/index.mts';
import { verifyManifestAsync } from '../../../../src/domain/enterprise/shardedEvidence';
import { chunkReaderOver } from '../../../../src/domain/enterprise/publication';
import { chunkKeyAddr } from '../../../../src/domain/enterprise/storageKeys';

async function committed() {
  const rt = makeRuntime({ tenant: customSpec('medium', { name: 'rt-hostile', users: 1200, projects: 20, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) });
  await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  await rt.pump(); await rt.drain();
  for (let h = 0; h < 40; h++) { const ids = rt.jobKeys(); const id = ids[0]?.slice('ft:gov:v1:ejob:'.length); const st = id ? (await rt.store.getJob(id))?.state : null; if (st === 'COMMITTED') break; await rt.world.clock.run(rt.world.clock.sleep(3_600_000)); await rt.pump(); await rt.drain(); }
  const raw: any = rt.world.kvs;
  const manifests = raw.rawKeys().map((k: string) => raw.rawGet(k)).filter((v: any) => v && Array.isArray(v.chunks) && v.dataset?.datasetId && typeof v.manifestHash === 'string');
  return { rt, raw, manifests: manifests as any[] };
}
const reader = (raw: any) => chunkReaderOver({ get: async (k: string) => raw.rawGet(k), set: async () => {}, delete: async () => {}, list: async () => ({ keys: [], nextCursor: null }) } as any);
const keyOf = (m: any, c: any) => chunkKeyAddr(m.dataset.datasetId, c.index, c.sha256.slice(0, 8));
const multi = (ms: any[]) => ms.find((m) => m.chunks.length >= 2) as any;

describe('content-addressed chunks through the production reader and verifier', () => {
  it('baseline: every committed manifest verifies and its chunks are stored under the content-addressed key the reader builds', async () => {
    const { raw, manifests } = await committed(); expect(manifests.length).toBeGreaterThan(0);
    for (const m of manifests) { for (const c of m.chunks) expect(raw.rawGet(keyOf(m, c)), `${m.dataset.datasetKind}#${c.index}`).toBeDefined(); const v = await verifyManifestAsync(m, reader(raw)); expect(v.status, JSON.stringify(v).slice(0, 200)).toBe('VERIFIED'); }
  }, 120000);
  it('a changed byte in a stored part is detected', async () => {
    const { raw, manifests } = await committed(); const m = multi(manifests); expect(m).toBeDefined();
    const c = m.chunks[0]; const k = keyOf(m, c); const v = raw.rawGet(k); raw.rawSet(k, { ...v, items: [{ ...v.items[0], active: !v.items[0].active }, ...v.items.slice(1)] });
    const r = await verifyManifestAsync(m, reader(raw)); expect(r.status).not.toBe('VERIFIED'); expect(r.mismatched.length).toBe(1);
  }, 120000);
  it('two parts swapped under each other\'s keys are detected', async () => {
    const { raw, manifests } = await committed(); const m = multi(manifests);
    const [a, b] = [m.chunks[0], m.chunks[1]]; const ka = keyOf(m, a), kb = keyOf(m, b); const va = raw.rawGet(ka), vb = raw.rawGet(kb);
    raw.rawSet(ka, vb); raw.rawSet(kb, va);
    const r = await verifyManifestAsync(m, reader(raw)); expect(r.status).not.toBe('VERIFIED');
  }, 120000);
  it('a missing part is detected, never read as empty', async () => {
    const { raw, manifests } = await committed(); const m = multi(manifests);
    raw.rawDelete(keyOf(m, m.chunks[1]));
    const r = await verifyManifestAsync(m, reader(raw)); expect(r.status).not.toBe('VERIFIED');
  }, 120000);
  it('an orphan part with a DIFFERENT body for the same index (an interrupted earlier batch) does not change the verified result', async () => {
    const { raw, manifests } = await committed(); const m = multi(manifests);
    const c = m.chunks[0]; const v = raw.rawGet(keyOf(m, c));
    raw.rawSet(chunkKeyAddr(m.dataset.datasetId, c.index, 'deadbeef'), { ...v, items: v.items.slice(1) });
    const r = await verifyManifestAsync(m, reader(raw)); expect(r.status).toBe('VERIFIED');
  }, 120000);
  it('a part stored ONLY under the legacy index key still verifies (dual read) and a wrong body there is detected', async () => {
    const { raw, manifests } = await committed(); const m = multi(manifests); const c = m.chunks[0];
    const k = keyOf(m, c); const v = raw.rawGet(k); const legacy = k.split(':').slice(0, -1).join(':');
    raw.rawDelete(k); raw.rawSet(legacy, v); expect((await verifyManifestAsync(m, reader(raw))).status).toBe('VERIFIED');
    raw.rawSet(legacy, { ...v, items: v.items.slice(1) }); expect((await verifyManifestAsync(m, reader(raw))).status).not.toBe('VERIFIED');
  }, 120000);
});
