/**
 * Helpers for the Lane 1 publication tests: a world from the shared scale harness, a KvStore over its FakeKvs, a fencing double, and a hash-chain port
 * double whose entries are written THROUGH the same KvStore (so the harness numbers and can kill the chain writes like any other write).
 */
import { createWorld, generateTenant, WhereConditions, type World } from '../support/scale/index.mts';
import { forgeKvsAdapter, type KvStore, type Fence, type ChainPort, type ChainRegistration, type PublicationDeps } from '../../src/domain/enterprise/kvPort';
import { chainHashOf, chainPayloadHash } from '../../src/domain/enterprise/governanceRecord';
import { buildChunks, buildManifest, deriveDatasetId, startJob, type DatasetKind } from '../../src/domain/enterprise/shardedEvidence';
import { NO_ACTOR } from '../../src/domain/enterprise/actorRef';

export const TENANT = generateTenant('small', { seed: 'lane1-publication' });
export const GENESIS = '0'.repeat(64);
export const CHAIN_PREFIX = 'ft:chain:v2:e:';
export const CHAIN_HEAD = 'ft:chain:v2:head';

export const mkWorld = (limits: Record<string, number> = {}): World => createWorld({ tenant: TENANT, limits: limits as any });
export const kvOf = (w: World): KvStore => forgeKvsAdapter(w.kvs.kvs, WhereConditions.beginsWith);

export class FenceDouble {
  current = 0;
  /** Starts a new writer: its token is higher than every previous one and makes all earlier tokens stale. */
  acquire(): Fence { const token = ++this.current; return { token, check: async () => token >= this.current }; }
}

/** Chain double with the real chain's shape: entry then head are two writes; an entry without a head is recoverable; lookups scan entries. */
export function kvChainPort(kv: KvStore): ChainPort {
  const all = async (): Promise<any[]> => {
    const out: any[] = []; let cursor: string | null = null;
    do { const p = await kv.list(CHAIN_PREFIX, cursor, 50); for (const k of p.keys) out.push(await kv.get(k)); cursor = p.nextCursor; } while (cursor);
    return out.sort((a, b) => a.chainIndex - b.chainIndex);
  };
  const toReg = (e: any): ChainRegistration => ({ chainIndex: e.chainIndex, chainHash: e.chainHash, previousHash: e.previousHash, snapshotHash: e.snapshotHash, snapshotKey: e.snapshotKey });
  return {
    async lookup({ payload, snapshotKey }) { const h = chainPayloadHash(payload); const e = (await all()).find(x => x.snapshotHash === h && x.snapshotKey === snapshotKey); return e ? toReg(e) : null; },
    async register({ payload, snapshotKey }) {
      const h = chainPayloadHash(payload);
      const entries = await all();
      const found = entries.find(x => x.snapshotHash === h && x.snapshotKey === snapshotKey);
      if (found) { await kv.set(CHAIN_HEAD, { lastIndex: found.chainIndex, lastHash: found.chainHash }, { ttl: { unit: 'DAYS', value: 90 } }); return toReg(found); }
      const last = entries[entries.length - 1];
      const entry = { chainIndex: last ? last.chainIndex + 1 : 0, snapshotHash: h, previousHash: last ? last.chainHash : GENESIS, chainHash: chainHashOf(last ? last.chainHash : GENESIS, payload), appendedUtc: '2026-12-05T10:00:00.000Z', schemaVersion: 'ft.govrecord@1', ruleSetVersion: 'RUN_MANIFEST', snapshotKey };
      await kv.set(`${CHAIN_PREFIX}${String(entry.chainIndex).padStart(10, '0')}`, entry, { failIfExists: true, ttl: { unit: 'DAYS', value: 90 } });
      await kv.set(CHAIN_HEAD, { lastIndex: entry.chainIndex, lastHash: entry.chainHash }, { ttl: { unit: 'DAYS', value: 90 } });
      return toReg(entry);
    },
    async listRegistrations() { return (await all()).map(toReg); },
  };
}

export const T0 = '2026-12-05T10:00:00.000Z';
export const SNAP = '1764583200000';
export const cov = { state: 'COMPLETE', reason: null, basis: 'B' } as any;

/** A publication input for the given job id: one dataset per kind, `n` items each (chunks are large, so several chunks per dataset). */
export function mkInput(jobId = 'job_pub00001', kinds: DatasetKind[] = ['accounts', 'projects'], n = 120, pad = 3000, snapshotId = SNAP) {
  const datasets = kinds.map((k) => {
    const identity = { datasetId: deriveDatasetId(snapshotId, k), datasetKind: k, schemaVersion: 'ecl.dataset@1' } as any;
    const b = buildChunks(identity, Array.from({ length: n }, (_, i) => ({ id: String(i), pad: 'y'.repeat(pad) })));
    if (!b.ok) throw new Error(b.errors.join());
    const m = buildManifest({ dataset: identity, collectionContext: 'ADMIN_INITIATED', coverage: cov, jobId, createdAtUtc: T0, chunkRefs: b.chunks.map(c => c.ref) });
    if (!m.ok) throw new Error(m.errors.join());
    return { chunks: b.chunks, manifest: m.value };
  });
  const j = startJob({ jobId, createdAtUtc: T0, expectedDatasets: kinds });
  if (!j.ok) throw new Error(j.errors.join());
  return { snapshotId, job: j.value, datasets };
}

export function mkDeps(w: World, fence: Fence, extra: Partial<PublicationDeps> = {}): PublicationDeps {
  const kv = kvOf(w);
  return { kv, fence, chain: kvChainPort(kv), clock: { nowMs: () => w.clock.now() }, actor: NO_ACTOR, ...extra };
}

/** Run `fn` as one async invocation (900 s limit, killable). Returns the harness result. */
export const invoke = <T>(w: World, fn: () => Promise<T>) => w.runAsync(fn);
export const govKeys = (w: World) => w.kvs.rawKeys('ft:gov:v1:');
export const lastWriteSeq = (w: World) => w.meter.writeOps().reduce((m, o) => Math.max(m, o.writeSeq), 0);
