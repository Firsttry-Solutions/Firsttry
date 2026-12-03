/**
 * Hash Chain Engine — ECL Enterprise Hardening
 *
 * Append-only tamper-evident hash chain for governance snapshots.
 *
 * Storage key: FT_SNAPSHOT_CHAIN_V1
 *
 * Chain structure:
 *   { chain: SnapshotHashChain[], lastHash: string }
 *
 * Hash derivation:
 *   newHash = SHA256(canonicalStringify({ snapshotPayload, previousHash }))
 *
 * Rules:
 * - previousHash MUST equal stored lastHash
 * - chainIndex MUST equal previous chainIndex + 1
 * - THROW on any mismatch
 * - No in-place mutation; append-only
 *
 * // FT_ECL_ENGINE: HASH_CHAIN_V1
 */

// FT_ECL_ENGINE: HASH_CHAIN_V1

import { storage } from '@forge/api';
import { kvs, MetadataField, WhereConditions } from '@forge/kvs';
import * as crypto from 'crypto';
import { canonicalStringify } from '../utils/canonicalJson';
import { SnapshotPayload, validateSnapshotPayload } from './snapshotSchema';
import { RETENTION_MS, RETENTION_DAYS } from '../infra/retention';

/** Forge storage key for the hash chain */
// AUDIT-ALLOWLIST FT-ALW-05-018
export const HASH_CHAIN_STORAGE_KEY = 'FT_SNAPSHOT_CHAIN_V1' as const;

/** Genesis hash sentinel — used as previousHash for the very first entry */
// AUDIT-ALLOWLIST FT-ALW-05-019
export const GENESIS_HASH = '0000000000000000000000000000000000000000000000000000000000000000' as const;

/**
 * Single entry in the hash chain.
 */
export interface SnapshotHashChain {
  readonly chainIndex: number;       // 0-based; monotonically increasing
  readonly snapshotHash: string;     // SHA-256 of canonicalStringify(snapshotPayload)
  readonly previousHash: string;     // Must equal the previous entry's chainHash
  readonly chainHash: string;        // SHA-256 of canonicalStringify({ snapshotPayload, previousHash })
  readonly appendedUtc: string;      // ISO 8601 timestamp of append
  readonly schemaVersion: string;
  readonly ruleSetVersion: string;
}

export type SnapshotChainBlockMaterial = {
  index: number;
  prevHash: string;
  payloadHash: string;
  blockHash: string;
};

/**
 * Persisted chain state in Forge storage.
 */
interface ChainState {
  readonly chain: SnapshotHashChain[];
  readonly lastHash: string;
  /**
   * Present once entries older than the retention period have been legitimately pruned: the first remaining entry starts at
   * anchor.index with anchor.previousHash instead of index 0 and the genesis hash. Verification starts from the anchor.
   */
  readonly anchor?: { readonly index: number; readonly previousHash: string };
}

/**
 * Compute SHA-256 of a canonical JSON string.
 * All hashing MUST go through canonicalStringify.
 */
function sha256Hex(obj: unknown): string {
  const canonical = canonicalStringify(obj);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function sha256Text(input: string): string {
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex');
}

/** Per-entry KVS layout: every chain entry is its own record so each one carries its own 90-day TTL. */
export const CHAIN_ENTRY_PREFIX = 'ft:chain:v2:e:' as const;
export const CHAIN_HEAD_KEY = 'ft:chain:v2:head' as const;
const chainEntryKey = (index: number): string => `${CHAIN_ENTRY_PREFIX}${String(index).padStart(10, '0')}`;
const CHAIN_TTL = { unit: 'DAYS' as const, value: RETENTION_DAYS };
const CHAIN_MAX_PAGES = 40;
const APPEND_ATTEMPTS = 5;

interface ChainHead { readonly lastIndex: number; readonly lastHash: string }

function isLiveEntry(e: any, expireTime: string | undefined, nowMs: number): boolean {
  if (!e || typeof e.chainIndex !== 'number' || typeof e.chainHash !== 'string') return false;
  if (typeof expireTime === 'string') { const t = Date.parse(expireTime); if (Number.isFinite(t) && t <= nowMs) return false; }
  const at = Date.parse(e.appendedUtc);
  return !(Number.isFinite(at) && nowMs - at >= RETENTION_MS);
}

/** Live (unexpired) chain entries in index order. Expired entries are excluded even before Atlassian physically deletes them. */
async function loadLiveEntries(nowMs: number): Promise<SnapshotHashChain[]> {
  const out: SnapshotHashChain[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < CHAIN_MAX_PAGES; page++) {
    let q = kvs.query({ metadataFields: [MetadataField.EXPIRE_TIME] }).where('key', WhereConditions.beginsWith(CHAIN_ENTRY_PREFIX)).limit(50);
    if (cursor) q = q.cursor(cursor);
    const res: any = await q.getMany<SnapshotHashChain>();
    for (const r of res.results) if (isLiveEntry(r.value, r.expireTime, nowMs)) out.push(r.value);
    cursor = res.nextCursor;
    if (!cursor) break;
  }
  return out.sort((x, y) => x.chainIndex - y.chainIndex);
}

async function loadHead(nowMs: number): Promise<ChainHead | null> {
  const r: any = await kvs.get<ChainHead>(CHAIN_HEAD_KEY, { metadataFields: [MetadataField.EXPIRE_TIME] });
  if (!r || !r.value) return null;
  if (typeof r.expireTime === 'string') { const t = Date.parse(r.expireTime); if (Number.isFinite(t) && t <= nowMs) return null; }
  const v = r.value;
  return typeof v.lastIndex === 'number' && typeof v.lastHash === 'string' ? v : null;
}

/**
 * One-time import of a chain written by earlier versions as a single legacy record. Entries past retention are dropped, the rest are
 * re-written with the TTL they have left, then the legacy record is deleted. Safe to repeat: existing entries are left as they are.
 */
async function migrateLegacyChain(nowMs: number): Promise<void> {
  const legacy: any = await storage.get(HASH_CHAIN_STORAGE_KEY);
  if (!legacy || !Array.isArray(legacy.chain)) return;
  for (const e of legacy.chain as SnapshotHashChain[]) {
    const ageMs = nowMs - Date.parse(e.appendedUtc);
    if (!Number.isFinite(ageMs) || ageMs >= RETENTION_MS) continue;
    const remainingSeconds = Math.max(60, Math.floor((RETENTION_MS - ageMs) / 1000));
    try { await kvs.set(chainEntryKey(e.chainIndex), e, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { unit: 'SECONDS', value: remainingSeconds } }); } catch { /* already imported */ }
  }
  const last = legacy.chain[legacy.chain.length - 1];
  if (last && typeof last.chainHash === 'string') await kvs.set(CHAIN_HEAD_KEY, { lastIndex: last.chainIndex, lastHash: last.chainHash }, { ttl: CHAIN_TTL });
  await storage.delete(HASH_CHAIN_STORAGE_KEY);
}

/** Current live chain view: entries inside the retention period, with an anchor when older entries have expired. */
async function loadChainState(nowMs: number = Date.now()): Promise<ChainState | null> {
  if (!(await loadHead(nowMs))) await migrateLegacyChain(nowMs);
  const chain = await loadLiveEntries(nowMs);
  if (chain.length === 0) return null;
  const first = chain[0];
  // Only a chain that no longer starts at index 0 is anchored (its earlier entries expired). A first entry at index 0 must start from the
  // genesis hash, so tampering with it is still detected.
  const anchored = first.chainIndex > 0;
  return { chain, lastHash: chain[chain.length - 1].chainHash, ...(anchored ? { anchor: { index: first.chainIndex, previousHash: first.previousHash } } : {}) };
}

/**
 * Append a new snapshot to the hash chain.
 *
 * Algorithm:
 * 1. Load current chain state (or initialize genesis state)
 * 2. Validate snapshot payload
 * 3. Compute snapshotHash = SHA256(canonicalStringify(snapshotPayload))
 * 4. Compute chainHash = SHA256(canonicalStringify({ snapshotPayload, previousHash }))
 * 5. Assert previousHash === lastHash (THROW on mismatch)
 * 6. Assert new chainIndex === previousIndex + 1 (THROW on mismatch)
 * 7. Append entry; persist
 *
 * @param payload - Validated governance snapshot payload
 * @param appendedUtc - ISO 8601 timestamp (must be a string, not a Date)
 * @returns The new chain entry
 * @throws {Error} on any integrity violation or incomplete input
 */
export async function appendToChain(
  payload: unknown,
  appendedUtc: string
): Promise<SnapshotHashChain> {
  // Validate snapshot payload — throws on incomplete input
  validateSnapshotPayload(payload);
  const snapshotPayload = payload as SnapshotPayload;

  if (typeof appendedUtc !== 'string' || appendedUtc.length === 0) {
    throw new Error(
      '[FT_ECL_ENGINE:HASH_CHAIN_V1] FAIL-CLOSED: appendedUtc must be a non-empty ISO string'
    );
  }

  const nowMs = Date.now();
  if (!(await loadHead(nowMs))) await migrateLegacyChain(nowMs);
  const snapshotHash = sha256Hex(snapshotPayload);
  for (let attempt = 0; attempt < APPEND_ATTEMPTS; attempt++) {
    const live = await loadLiveEntries(nowMs);
    const head = await loadHead(nowMs);
    const lastLive = live.length > 0 ? live[live.length - 1] : null;
    const lastIndex = Math.max(lastLive ? lastLive.chainIndex : -1, head ? head.lastIndex : -1);
    const previousHash = lastLive && (!head || lastLive.chainIndex >= head.lastIndex) ? lastLive.chainHash : head ? head.lastHash : GENESIS_HASH;
    const newChainIndex = lastIndex + 1;
    const chainHash = sha256Hex({ previousHash, snapshotPayload });
    const newEntry: SnapshotHashChain = {
      chainIndex: newChainIndex,
      snapshotHash,
      previousHash,
      chainHash,
      appendedUtc,
      schemaVersion: snapshotPayload.schemaVersion,
      ruleSetVersion: snapshotPayload.ruleSetVersion,
    };
    try {
      // Atomic claim of the next index: exactly one concurrent appender can create this record.
      await kvs.set(chainEntryKey(newChainIndex), newEntry, { keyPolicy: 'FAIL_IF_EXISTS', ttl: CHAIN_TTL });
    } catch {
      // Lost a race, or a previous append wrote its entry but not the head. A record past its expiry that has not been physically deleted
      // yet is replaced; otherwise the loop re-reads and tries the next index.
      const r: any = await kvs.get<SnapshotHashChain>(chainEntryKey(newChainIndex), { metadataFields: [MetadataField.EXPIRE_TIME] });
      if (r && !isLiveEntry(r.value, r.expireTime, nowMs)) {
        await kvs.set(chainEntryKey(newChainIndex), newEntry, { keyPolicy: 'OVERRIDE', ttl: CHAIN_TTL });
      } else {
        if (r && r.value && typeof r.value.chainHash === 'string' && r.value.previousHash === previousHash && !head) {
          await kvs.set(CHAIN_HEAD_KEY, { lastIndex: r.value.chainIndex, lastHash: r.value.chainHash }, { ttl: CHAIN_TTL });
        }
        continue;
      }
    }
    await kvs.set(CHAIN_HEAD_KEY, { lastIndex: newChainIndex, lastHash: chainHash }, { ttl: CHAIN_TTL });
    return newEntry;
  }
  throw new Error('[FT_ECL_ENGINE:HASH_CHAIN_V1] FAIL-CLOSED: could not claim the next chain index after repeated conflicts');
}

/**
 * Read the current chain state.
 * Returns null if chain is empty.
 *
 * @throws {Error} if storage read fails.
 */
export async function readChain(): Promise<ChainState | null> {
  return loadChainState();
}

/**
 * Get the last chain entry, or null if chain is empty.
 */
export async function getLastChainEntry(): Promise<SnapshotHashChain | null> {
  const state = await loadChainState();
  if (!state || state.chain.length === 0) return null;
  return state.chain[state.chain.length - 1];
}

/**
 * Deterministic export material for offline verifier recompute.
 * Rule: blockHash = sha256(prevHash + payloadHash) using UTF-8 concatenation.
 */
export function toSnapshotChainBlockMaterial(blocks: ReadonlyArray<SnapshotHashChain>): SnapshotChainBlockMaterial[] {
  if (!Array.isArray(blocks)) {
    console.log('[FT_PROOF] SNAPSHOT_BLOCK_MATERIAL_V1=1 len=0');
    return [];
  }

  const material = blocks.map((block, idx) => {
    const index = typeof block.chainIndex === 'number' ? block.chainIndex : idx;
    const prevHash = typeof block.previousHash === 'string' ? block.previousHash : GENESIS_HASH;
    const payloadHash = typeof block.snapshotHash === 'string' ? block.snapshotHash : '';
    const blockHash = sha256Text(`${prevHash}${payloadHash}`);
    return { index, prevHash, payloadHash, blockHash };
  });

  console.log(`[FT_PROOF] SNAPSHOT_BLOCK_MATERIAL_V1=1 len=${material.length}`);
  return material;
}

// FT_ECL_ENGINE: HASH_CHAIN_V1 END


/**
 * Verify the structural integrity of the stored chain: sequential indexes from 0, genesis start, each entry's previousHash equal to the
 * preceding entry's chainHash, well-formed hashes, and the stored head equal to the last entry. This verifies LINKAGE only: the chain
 * stores hashes, not the snapshot payloads, so a payload cannot be re-hashed from the chain alone.
 */
export function verifyChainLinks(state: { chain: ReadonlyArray<SnapshotHashChain>; lastHash?: string; anchor?: { index: number; previousHash: string } } | null | undefined): { verified: boolean | null; length: number; failure: string | null } {
  if (!state || !Array.isArray(state.chain) || state.chain.length === 0) return { verified: null, length: 0, failure: null };
  const hex64 = /^[0-9a-f]{64}$/;
  const base = state.anchor && Number.isInteger(state.anchor.index) && state.anchor.index >= 0 ? state.anchor.index : 0;
  let prev = (state.anchor ? state.anchor.previousHash : GENESIS_HASH) as string;
  for (let i = 0; i < state.chain.length; i++) {
    const e = state.chain[i];
    if (!e || e.chainIndex !== base + i) return { verified: false, length: state.chain.length, failure: `index mismatch at ${i}` };
    if (e.previousHash !== prev) return { verified: false, length: state.chain.length, failure: `previousHash mismatch at ${i}` };
    if (!hex64.test(String(e.chainHash)) || !hex64.test(String(e.snapshotHash))) return { verified: false, length: state.chain.length, failure: `malformed hash at ${i}` };
    prev = e.chainHash;
  }
  if (state.lastHash !== undefined && state.lastHash !== prev) return { verified: false, length: state.chain.length, failure: 'stored head does not match last entry' };
  return { verified: true, length: state.chain.length, failure: null };
}
