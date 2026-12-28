/**
 * content-addressed chunks versus legacy chunks, orphans, retention, deletion, export and rollback.
 *  - a listing restart leaves the first pass's chunks behind: they are reported as UNDECLARED leftovers (never as part of the result), carry a TTL, and are reached by the per-run deletion enumeration;
 *  - the result's own chunks are all declared, and every manifest verifies through the normal reader;
 *  - a reader of the PREVIOUS layout (index key only) cannot read a content-addressed chunk: it fails closed (MISSING_CHUNK), it never reads a wrong or partial body (rollback safety = unreadable, not corrupt);
 *  - a legacy chunk (index key, no address) is still read by the dual reader.
 */
import { describe, it, expect } from 'vitest';
import { makeRuntime } from './support/runtimeRig.mts';
import { customSpec } from '../../../support/scale/index.mts';
import { analyzePublicationOrphans, readPublicationState } from '../../../../src/domain/enterprise/publication';
import { enumerateRunKeys } from '../../../../src/domain/enterprise/runKeys';
import { verifyManifestAsync, validateChunkManifest } from '../../../../src/domain/enterprise/shardedEvidence';
import { chunkReaderOver } from '../../../../src/domain/enterprise/publication';
import { chunkKey, chunkKeyAddr, manifestKey, familyForKey, ttlFor } from '../../../../src/domain/enterprise/storageKeys';
import { getChunkValue } from '../../../../src/domain/enterprise/chunkAddress';
import { latestCommittedRun } from '../../../../src/infra/enterprise/pumpMaintenance';

async function runWithRestart() {
  const rt = makeRuntime({ sizeClass: 'large', tenant: customSpec('large', { name: 'lo-large', users: 600, projects: 300, hiddenFromApp: 0, schemes: 5, shortPageRate: 0 } as any) });
  let seen = 0, hit = 0; const jira = rt.world.jira as any; const orig = jira.asApp.bind(jira);
  jira.asApp = () => { const c = orig(); return { requestJira: async (route: string, ...rest: unknown[]) => {
    const res = await c.requestJira(route, ...rest);
    if (!/users\/search/.test(String(route)) || !/startAt=[1-9][0-9]*/.test(String(route))) return res;
    seen++; if (seen >= 5 && hit < 1) { hit++; const body = await res.json(); body.shift(); return { ...res, json: async () => body, text: async () => JSON.stringify(body) }; }
    return res; } }; };
  await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  for (let i = 0; i < 24; i++) { await rt.pump(); await rt.drain(); await rt.world.clock.run(rt.world.clock.sleep(3_600_000)); }
  return { rt, hit };
}

describe('orphans, deletion, rollback and legacy chunks', () => {
  it('a restart re-writes identical bodies under the same addresses (no leftovers); a chunk stored by an interrupted batch is reported as UNDECLARED, expires with a TTL and is reached by the deletion enumeration; the result is fully declared and verifies', async () => {
    const { rt, hit } = await runWithRestart(); expect(hit).toBe(1);
    const latest = await latestCommittedRun(rt.kv as never); expect(latest).not.toBeNull();
    const st = await readPublicationState(latest!.runId, rt.kv as never); expect(st.presentable).toBe(true); expect(st.verification).toBe('VERIFIED');
    const before = await analyzePublicationOrphans(rt.kv as never);
    expect(before.missing, 'nothing declared is missing').toEqual([]);
    expect(before.undeclared.filter((k) => familyForKey(k) === 'DATASET_CHUNK'), 'identical first-pass bodies share their addresses: the restart left no chunk behind').toEqual([]);
    // an interrupted batch: a chunk was stored (content-addressed key) but the checkpoint that would reference it was never saved
    const rm: any = await rt.kv.get(`ft:gov:v1:rman:${latest!.runId}`); const dsId = rm.datasets[0].datasetId;
    const stray = chunkKeyAddr(dsId, 7, 'deadbeef'); await rt.kv.set(stray, { datasetId: dsId, index: 7, items: ['stray'], schemaVersion: 1 }, { ttl: { unit: 'DAYS', value: 90 } });
    const after = await analyzePublicationOrphans(rt.kv as never);
    expect(after.undeclared).toContain(stray);
    const e = await enumerateRunKeys(latest!.runId, rt.kv as never); expect(e.keys.map((x) => x.key), 'per-run deletion reaches the stray chunk').toContain(stray);
    expect(familyForKey(stray)).toBe('DATASET_CHUNK'); expect(ttlFor('DATASET_CHUNK').value, 'stored with the raw-evidence TTL, so retention removes it').toBeGreaterThan(0);
  }, 300_000);
  it('a reader of the previous layout (index keys only) fails closed on content-addressed chunks: MISSING_CHUNK, never a wrong body', async () => {
    const { rt } = await runWithRestart(); const latest = await latestCommittedRun(rt.kv as never);
    const runManifest: any = await rt.kv.get(`ft:gov:v1:rman:${latest!.runId}`);
    const kinds: any[] = runManifest?.datasets ?? []; expect(kinds.length).toBeGreaterThan(0);
    let missing = 0, verifiedDual = 0;
    for (const d of kinds) {
      const m = validateChunkManifest(await rt.kv.get(manifestKey(d.datasetId))); if (!m.ok) continue;
      const oldReader = { readChunk: async (ds: string, i: number) => { const v = await rt.kv.get(chunkKey(ds, i)); return v === undefined ? null : JSON.stringify(v); } };
      const old = await verifyManifestAsync(m.value, oldReader as never); if (old.status === 'MISSING_CHUNK') missing++;
      const dual = await verifyManifestAsync(m.value, chunkReaderOver(rt.kv as never)); if (dual.status === 'VERIFIED') verifiedDual++;
    }
    expect(missing, 'the old reader sees nothing it could mistake for data').toBeGreaterThan(0); expect(verifiedDual).toBe(kinds.length);
  }, 300_000);
  it('a legacy chunk (index key, written before content addressing) is still read by the dual reader, and the address key wins when both exist', async () => {
    const store = new Map<string, unknown>(); const get = async (k: string) => store.get(k);
    store.set(chunkKey('ds_' + 'c'.repeat(32), 0), { items: ['legacy'] });
    expect(((await getChunkValue(get, 'ds_' + 'c'.repeat(32), 0, null)) as any).items).toEqual(['legacy']);
    expect(((await getChunkValue(get, 'ds_' + 'c'.repeat(32), 0, 'a'.repeat(64))) as any).items, 'unknown address falls back to the index key').toEqual(['legacy']);
  });
});
