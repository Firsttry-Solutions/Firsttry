/**
 * Ports for the publication, deletion and retention services (types and one adapter; no state, no tenant identifier: Forge storage is per installation).
 *
 *  KvStore     string-keyed storage with TTL, create-only writes and paged prefix listing. `forgeKvsAdapter` maps it onto the `kvs` object of @forge/kvs
 *              (injected, so this module imports nothing from Forge and the same code runs against the scale harness FakeKvs).
 *  Fence       an injected fencing token: `check()` is consulted before every write; a token that is no longer current is refused. Plain-key writes cannot be
 *              fenced by the storage layer (kvlock.ts documents that), so the check-to-write window is a stated limitation; chunk and manifest keys are
 *              content-determined, so two writers of the SAME job write identical bytes, and a conflicting job is refused by its content hash.
 *  ChainPort   hash-chain registration of a run manifest. The current chain code accepts only snapshot payloads (G06 kind switch not done), so no adapter to the
 *              real chain exists yet; the port is idempotent by (snapshotKey, payload hash) so a retry after an interruption never appends twice.
 */
import type { ActorRef } from './actorRef';
import type { Clock } from './sharedContracts';
import type { ChunkManifest } from './shardedEvidence';
import type { VerifyResult } from './shardedEvidence';

export interface SetOptions { ttl?: { unit: 'DAYS'; value: number }; failIfExists?: boolean }
export interface KvPage { keys: string[]; nextCursor: string | null }
export interface KvStore {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, options?: SetOptions): Promise<void>;
  delete(key: string): Promise<void>;
  list(prefix: string, cursor: string | null, limit: number): Promise<KvPage>;
}

export interface Fence { readonly token: number; check(): Promise<boolean> }

/** `appendedUtc` (R66, additive and optional so records written before it stay valid): the chain entry's append time, retained in the job record so a later verification can tell an expired entry (90-day chain TTL) from a removed one. */
export interface ChainRegistration { chainIndex: number; chainHash: string; previousHash: string; snapshotHash: string; snapshotKey: string; appendedUtc?: string }
export interface ChainRequest { runId: string; payload: unknown; snapshotKey: string }
export interface ChainPort {
  lookup(r: ChainRequest): Promise<ChainRegistration | null>;
  /** Idempotent: a second call for the same (snapshotKey, payload) returns the existing registration and appends nothing. */
  register(r: ChainRequest): Promise<ChainRegistration>;
  listRegistrations(): Promise<ChainRegistration[]>;
}

export interface PublicationDeps {
  kv: KvStore; fence: Fence; chain: ChainPort; clock: Clock; actor?: ActorRef;
  /** The stepwise piece check of a caller that publishes with `chunksVerifiedByCaller` (resumable, paced in storage units). It may throw to park the publication; nothing is marked until it returns. */
  verifyChunks?: (manifests: readonly ChunkManifest[]) => Promise<VerifyResult[]>;
}

/** Page size used for every prefix listing (the product's existing queries use 50; the platform maximum is not documented). */
export const LIST_PAGE_SIZE = 50;

/** Adapter over the Forge `kvs` object. `whereBeginsWith` is `WhereConditions.beginsWith` from @forge/kvs, injected. */
export function forgeKvsAdapter(kvs: any, whereBeginsWith: (prefix: string) => unknown): KvStore {
  return {
    get: (key) => kvs.get(key),
    set: (key, value, o) => kvs.set(key, value, { ...(o?.ttl ? { ttl: o.ttl } : {}), ...(o?.failIfExists ? { keyPolicy: 'FAIL_IF_EXISTS' } : {}) }),
    delete: (key) => kvs.delete(key),
    async list(prefix, cursor, limit) {
      let q = kvs.query().where('key', whereBeginsWith(prefix)).limit(limit);
      if (cursor) q = q.cursor(cursor);
      const res = await q.getMany();
      return { keys: (res.results as Array<{ key: string }>).map((r) => r.key), nextCursor: res.nextCursor ?? null };
    },
  };
}

/** Platform write failures the services translate into explicit results; everything else propagates unchanged. */
export const isRateLimited = (e: unknown): boolean => !!e && typeof e === 'object' && ((e as { code?: unknown }).code === 'RATE_LIMITED' || (e as { status?: unknown }).status === 429);
export const retryAfterOf = (e: unknown): number | null => {
  const v = (e as { extra?: { retryAfterSec?: unknown } })?.extra?.retryAfterSec;
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
};
export const isKvKilled = (e: unknown): boolean => !!e && typeof e === 'object' && (e as { code?: unknown }).code === 'FORGE_INVOCATION_KILLED';

/** Every key under a prefix, paged. Throws LIST_BUDGET_EXCEEDED rather than silently truncating when `max` keys are exceeded. */
export async function listAllKeys(kv: KvStore, prefix: string, max = 100_000): Promise<string[]> {
  const out: string[] = []; let cursor: string | null = null;
  do { const p: KvPage = await kv.list(prefix, cursor, LIST_PAGE_SIZE); out.push(...p.keys); cursor = p.nextCursor; if (out.length > max) throw new Error('LIST_BUDGET_EXCEEDED'); } while (cursor);
  return out;
}
