/**
 * publication integrity against concurrent modification, deletion, expired leases and stale workers BETWEEN verification and the commit marker.
 * Invariant: whatever happens in that window, a run is never PRESENTED as committed unless its stored data verifies, and a stale holder never writes the commit marker.
 */
import { describe, it, expect } from 'vitest';
import { publishDatasets, readPublicationState } from '../../../../src/domain/enterprise/publication';
import { chunkKey, jobKey, manifestKey } from '../../../../src/domain/enterprise/storageKeys';
import { runManifestKey } from '../../../../src/domain/enterprise/runManifest';
import { mkWorld, kvOf, mkInput, mkDeps, FenceDouble, invoke, kvChainPort } from '../../../__mocks__/publication-harness';

const RUN = 'job_pub00001';
async function run(mutate: (w: any, input: any, fence: FenceDouble) => Promise<void>) {
  const w = mkWorld(); const fence = new FenceDouble(); const input = mkInput(RUN); const f = fence.acquire(); const kv = kvOf(w);
  const base = kvChainPort(kv);
  const deps = mkDeps(w, f, { chain: { ...base, register: async (req: any) => { await mutate(w, input, fence); return base.register(req); } } as never });
  const r = await invoke(w, () => publishDatasets(input, deps));
  const st = await invoke(w, () => readPublicationState(RUN, kv));
  const rec: any = await invoke(w, () => kv.get(jobKey(RUN)));
  const out = { r: r.value as any, st: st.value as any, committedMarker: rec.value?.job?.state === 'COMMITTED' };
  if (process.env.R6_DBG) console.log('R6PUB', JSON.stringify({ status: out.r.status, code: out.r.code ?? null, marker: out.committedMarker, phase: out.st.phase, verification: out.st.verification, presentable: out.st.presentable }));
  return out;
}
const chunk0 = (input: any) => chunkKey(input.datasets[0].manifest.dataset.datasetId, 0);

describe('between verification and the commit marker', () => {
  it('baseline: no interference commits and is presentable', async () => {
    const x = await run(async () => undefined);
    expect(x.r.status).toBe('COMMITTED'); expect(x.st.presentable).toBe(true);
  });
  it('a chunk is DELETED by another actor after verification: never presented (verification = MISSING_CHUNK)', async () => {
    const x = await run(async (w, input) => { const kv = kvOf(w); await kv.delete(chunk0(input)); });
    expect(x.st.presentable, `status=${x.r.status} marker=${x.committedMarker}`).toBe(false);
    if (x.committedMarker) expect(x.st.verification).toBe('MISSING_CHUNK');
  });
  it('a chunk is OVERWRITTEN with different content after verification: never presented (HASH_MISMATCH)', async () => {
    const x = await run(async (w, input) => { const kv = kvOf(w); await kv.set(chunk0(input), { datasetId: 'x', index: 0, items: ['tampered'], schemaVersion: 1 }, { ttl: { unit: 'DAYS', value: 90 } }); });
    expect(x.st.presentable, `status=${x.r.status}`).toBe(false);
    if (x.committedMarker) expect(x.st.verification).toBe('HASH_MISMATCH');
  });
  it('the dataset manifest or the run manifest is DELETED after verification: never presented', async () => {
    const a = await run(async (w, input) => { await kvOf(w).delete(manifestKey(input.datasets[0].manifest.dataset.datasetId)); });
    expect(a.st.presentable).toBe(false); expect(a.r.status, 'the commit is refused, not marked').toBe('REFUSED'); expect(a.r.code).toBe('VERIFICATION_FAILED'); expect(a.committedMarker).toBe(false);
    const b = await run(async (w) => { await kvOf(w).delete(runManifestKey(RUN)); });
    expect(b.st.presentable).toBe(false); expect(b.r.status).toBe('REFUSED'); expect(b.committedMarker).toBe(false);
  });
  it('a STALE worker (a newer holder took over after verification) writes no commit marker', async () => {
    const x = await run(async (_w, _i, fence) => { fence.acquire(); });
    expect(x.r.status).toBe('REFUSED'); expect(x.r.code).toBe('STALE_FENCE'); expect(x.committedMarker).toBe(false); expect(x.st.presentable).toBe(false);
  });
});

import { leaseFence } from '../../../../src/infra/enterprise/collectionExecutor';
describe('an expired lease cannot write the commit marker', () => {
  const job = (expiresAtMs: number, generation = 3, state = 'RUNNING') => ({ state, lease: { holderId: 'h', generation, expiresAtMs } }) as never;
  it('the fence holds while the lease is valid and fails when it has expired, was taken over, or the job left RUNNING', async () => {
    let now = 1_000; const clock = { nowMs: () => now }; const store = (j: unknown) => ({ getJob: async () => j as never });
    expect(await leaseFence(store(job(5_000)), clock, 'j', { generation: 3 }).check()).toBe(true);
    now = 5_001; expect(await leaseFence(store(job(5_000)), clock, 'j', { generation: 3 }).check(), 'expired lease, nobody took over').toBe(false);
    now = 1_000; expect(await leaseFence(store(job(5_000, 4)), clock, 'j', { generation: 3 }).check(), 'taken over').toBe(false);
    expect(await leaseFence(store(job(5_000, 3, 'WAITING_QUOTA')), clock, 'j', { generation: 3 }).check()).toBe(false);
    expect(await leaseFence(store(null), clock, 'j', { generation: 3 }).check()).toBe(false);
  });
});
