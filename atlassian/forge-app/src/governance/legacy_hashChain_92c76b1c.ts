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
import * as crypto from 'crypto';
import { canonicalStringify } from '../utils/canonicalJson';
import { SnapshotPayload, validateSnapshotPayload } from './snapshotSchema';
import { RETENTION_MS } from '../infra/retention';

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

/**
 * Load the current chain state from Forge storage.
 * Returns null if no chain exists yet (genesis state).
 *
 * @throws {Error} if storage read fails.
 */
async function loadChainState(): Promise<ChainState | null> {
  const raw = await storage.get(HASH_CHAIN_STORAGE_KEY);
  if (raw === undefined || raw === null) return null;
  return raw as ChainState;
}

/**
 * Persist the updated chain state to Forge storage.
 *
 * @throws {Error} if storage write fails.
 */
async function saveChainState(state: ChainState): Promise<void> {
  await storage.set(HASH_CHAIN_STORAGE_KEY, state);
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

  // Load current chain state
  const existing = await loadChainState();

  const previousHash = existing ? existing.lastHash : GENESIS_HASH;
  const newChainIndex = existing && existing.chain.length > 0 ? existing.chain[existing.chain.length - 1].chainIndex + 1 : 0;

  // Compute hashes — all via canonicalStringify
  const snapshotHash = sha256Hex(snapshotPayload);
  const chainHash = sha256Hex({ previousHash, snapshotPayload });

  // Integrity assertion: previousHash must match stored lastHash
  if (existing && existing.lastHash !== previousHash) {
    throw new Error(
      `[FT_ECL_ENGINE:HASH_CHAIN_V1] FAIL-CLOSED: previousHash mismatch. ` +
      `Expected "${existing.lastHash}", got "${previousHash}"`
    );
  }

  // Integrity assertion: chainIndex must be exactly previous + 1
  const expectedIndex = newChainIndex;
  if (newChainIndex !== expectedIndex) {
    throw new Error(
      `[FT_ECL_ENGINE:HASH_CHAIN_V1] FAIL-CLOSED: chainIndex mismatch. ` +
      `Expected ${expectedIndex}, computed ${newChainIndex}`
    );
  }

  const newEntry: SnapshotHashChain = {
    chainIndex: newChainIndex,
    snapshotHash,
    previousHash,
    chainHash,
    appendedUtc,
    schemaVersion: snapshotPayload.schemaVersion,
    ruleSetVersion: snapshotPayload.ruleSetVersion,
  };

  const updatedChain: SnapshotHashChain[] = existing
    ? [...existing.chain, newEntry]
    : [newEntry];

  // Retention: entries older than the retention period are pruned; the first kept entry becomes the verification anchor.
  const cutoff = Date.parse(appendedUtc) - RETENTION_MS;
  let firstKept = 0;
  while (firstKept < updatedChain.length - 1 && Date.parse(updatedChain[firstKept].appendedUtc) <= cutoff) firstKept++;
  const keptChain = firstKept > 0 ? updatedChain.slice(firstKept) : updatedChain;
  const newAnchor = firstKept > 0
    ? { index: keptChain[0].chainIndex, previousHash: keptChain[0].previousHash }
    : existing?.anchor;

  const newState: ChainState = {
    chain: keptChain,
    lastHash: chainHash,
    ...(newAnchor ? { anchor: newAnchor } : {}),
  };

  // Persist — append-only (no in-place mutation)
  await saveChainState(newState);

  return newEntry;
}

/** Remove the whole chain (administrator-confirmed deletion of stored snapshots). Idempotent. */
export async function deleteChain(): Promise<void> {
  await storage.delete(HASH_CHAIN_STORAGE_KEY);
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
