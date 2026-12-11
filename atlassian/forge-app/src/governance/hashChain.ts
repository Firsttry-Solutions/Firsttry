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

import { kvs, MetadataField, WhereConditions } from '@forge/kvs';
import { isAlreadyExists, DELETE_JOB_KEY } from '../infra/kvlock';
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
  /** Key of the snapshot this entry registers. Informational (not part of any hash); it makes the chain a strictly enumerable membership list of the stored snapshots. Absent on entries written by earlier versions. */
  readonly snapshotKey?: string;
  /**
   * G06 kind switch (additive): absent on every snapshot entry (written by this or any earlier version, byte-identical to before) and 'RUN_MANIFEST' on an
   * entry that registers a governance run manifest. Informational (not part of any hash); the hash formula is the same for both kinds.
   */
  readonly kind?: 'RUN_MANIFEST';
}

/** Payload kinds the chain accepts. SNAPSHOT is the shipped kind and stays the default. */
export type ChainPayloadKind = 'SNAPSHOT' | 'RUN_MANIFEST';
export const RUN_MANIFEST_CHAIN_SCHEMA = 'ft.runmanifest@1' as const;
export const RUN_MANIFEST_CHAIN_RULESET = 'RUN_MANIFEST' as const;
export interface RunManifestChainPayload { readonly kind: 'RUN_MANIFEST'; readonly runId: string; readonly runManifestHash: string }

/** Strict validation of a run-manifest chain payload: exactly the three fields, a bounded run id and a 64-hex manifest hash. Throws (fail closed). */
export function validateRunManifestChainPayload(payload: unknown): RunManifestChainPayload {
  const p = payload as Record<string, unknown> | null;
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('[FT_ECL_ENGINE:HASH_CHAIN_V1] FAIL-CLOSED: run manifest chain payload must be an object');
  const keys = Object.keys(p).sort();
  if (keys.join(',') !== 'kind,runId,runManifestHash') throw new Error('[FT_ECL_ENGINE:HASH_CHAIN_V1] FAIL-CLOSED: run manifest chain payload must have exactly kind, runId, runManifestHash');
  if (p.kind !== 'RUN_MANIFEST') throw new Error('[FT_ECL_ENGINE:HASH_CHAIN_V1] FAIL-CLOSED: payload kind is not RUN_MANIFEST');
  if (typeof p.runId !== 'string' || !/^[A-Za-z0-9._-]{8,64}$/.test(p.runId)) throw new Error('[FT_ECL_ENGINE:HASH_CHAIN_V1] FAIL-CLOSED: runId is not a valid run id');
  if (typeof p.runManifestHash !== 'string' || !/^[0-9a-f]{64}$/.test(p.runManifestHash)) throw new Error('[FT_ECL_ENGINE:HASH_CHAIN_V1] FAIL-CLOSED: runManifestHash is not a 64-hex digest');
  return p as unknown as RunManifestChainPayload;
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
  /** Result of reconciling the persisted head with the live entries (see reconcile()). */
  readonly reconciliation?: 'CONSISTENT' | 'INCOMPLETE_APPEND_RECOVERABLE' | 'INCONSISTENT';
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
export const chainEntryKey = (index: number): string => `${CHAIN_ENTRY_PREFIX}${String(index).padStart(10, '0')}`;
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

export type ChainReconciliation = 'CONSISTENT' | 'INCOMPLETE_APPEND_RECOVERABLE' | 'INCONSISTENT';

/**
 * One-time import of a chain written by earlier versions as a single legacy record. Entries past retention are dropped (that is the
 * retention policy, not a failure), the rest are re-written with the TTL they have left. The legacy record is deleted ONLY after every
 * retained entry and the head have been read back and match. A duplicate-record conflict is accepted only when the stored entry is
 * identical; any other failure (network, quota, permission, a conflicting entry) aborts the migration and leaves the legacy record in
 * place, so the next call retries. The failure is raised, never swallowed.
 */
async function migrateLegacyChain(nowMs: number): Promise<void> {
  // A migration re-creates evidence records from the legacy record. While a deletion is open (a strict read of its job record) it must not: the
  // records it would create were never authorised, and the deletion removes the legacy record itself.
  const openJob = await kvs.get(DELETE_JOB_KEY);
  if (openJob !== undefined && openJob !== null) return;
  const legacy: any = await kvs.get(HASH_CHAIN_STORAGE_KEY);
  if (legacy === undefined || legacy === null) return;
  if (!Array.isArray(legacy.chain)) throw new Error('[FT_ECL_ENGINE:HASH_CHAIN_V1] legacy chain record is malformed; it was not migrated and was not deleted');
  const retained = (legacy.chain as SnapshotHashChain[]).filter((e) => {
    const ageMs = nowMs - Date.parse(e.appendedUtc);
    return Number.isFinite(ageMs) && ageMs < RETENTION_MS;
  });
  const same = (x: any, e: SnapshotHashChain) => !!x && x.chainIndex === e.chainIndex && x.chainHash === e.chainHash && x.previousHash === e.previousHash && x.snapshotHash === e.snapshotHash;
  for (const e of retained) {
    const remainingSeconds = Math.max(60, Math.floor((RETENTION_MS - (nowMs - Date.parse(e.appendedUtc))) / 1000));
    try {
      await kvs.set(chainEntryKey(e.chainIndex), e, { keyPolicy: 'FAIL_IF_EXISTS', ttl: { unit: 'SECONDS', value: remainingSeconds } });
    } catch (err: any) {
      if (!isAlreadyExists(err)) throw err;
      if (!same(await kvs.get(chainEntryKey(e.chainIndex)), e)) throw new Error('[FT_ECL_ENGINE:HASH_CHAIN_V1] a different chain entry already exists at an index being migrated; legacy record kept');
    }
  }
  if (retained.length > 0) {
    const last = retained[retained.length - 1];
    try {
      await kvs.set(CHAIN_HEAD_KEY, { lastIndex: last.chainIndex, lastHash: last.chainHash }, { keyPolicy: 'FAIL_IF_EXISTS', ttl: CHAIN_TTL });
    } catch (err: any) {
      if (!isAlreadyExists(err)) throw err;   // a head written meanwhile by a concurrent append is kept
    }
    for (const e of retained) if (!same(await kvs.get(chainEntryKey(e.chainIndex)), e)) throw new Error('[FT_ECL_ENGINE:HASH_CHAIN_V1] migration read-back failed; legacy record kept');
    if (!(await kvs.get(CHAIN_HEAD_KEY))) throw new Error('[FT_ECL_ENGINE:HASH_CHAIN_V1] migration head read-back failed; legacy record kept');
  }
  await kvs.delete(HASH_CHAIN_STORAGE_KEY);
}

/**
 * Reconcile the persisted head with the live entries. Three outcomes are told apart:
 *  - legitimate retention: entries expired by TTL (the head outlives the last entry by milliseconds) => nothing live, not an error;
 *  - recoverable incomplete append: an append wrote its entry and was interrupted before the head => the entry is trusted only because it
 *    links to the persisted head (or is the first entry from genesis), and the head is repaired on the next append;
 *  - integrity inconsistency: the head names an entry that is not the last live one, or the hashes differ, or the head is missing for a
 *    chain that does not start at genesis. Verification reports this as a failure.
 * Limit of what this proves: it shows that the retained entries link to each other and to the persisted head. Entries older than the
 * retention period no longer exist, so the first retained entry's predecessor cannot be checked, and a deletion of the newest entries
 * together with the head is indistinguishable from retention.
 */
function reconcile(entries: SnapshotHashChain[], head: ChainHead | null): ChainReconciliation | 'EMPTY' {
  if (entries.length === 0) return 'EMPTY';
  const last = entries[entries.length - 1];
  if (!head) return entries.length === 1 && last.chainIndex === 0 && last.previousHash === GENESIS_HASH ? 'INCOMPLETE_APPEND_RECOVERABLE' : 'INCONSISTENT';
  if (head.lastIndex === last.chainIndex) return head.lastHash === last.chainHash ? 'CONSISTENT' : 'INCONSISTENT';
  if (last.chainIndex === head.lastIndex + 1 && last.previousHash === head.lastHash) return 'INCOMPLETE_APPEND_RECOVERABLE';
  return 'INCONSISTENT';
}

interface Loaded { state: ChainState | null; head: ChainHead | null; status: ChainReconciliation | 'EMPTY'; last: SnapshotHashChain | null }

async function loadReconciled(nowMs: number): Promise<Loaded> {
  let head = await loadHead(nowMs);
  if (!head) { await migrateLegacyChain(nowMs); head = await loadHead(nowMs); }
  const chain = await loadLiveEntries(nowMs);
  const status = reconcile(chain, head);
  if (chain.length === 0) return { state: null, head, status, last: null };
  const first = chain[0];
  const last = chain[chain.length - 1];
  // Only a chain that no longer starts at index 0 is anchored (its earlier entries expired). A first entry at index 0 must start from the
  // genesis hash, so tampering with it is still detected.
  const anchored = first.chainIndex > 0;
  // On an inconsistency the persisted head is reported as the stored head, so verification fails instead of trusting the last entry.
  const lastHash = status === 'INCONSISTENT' ? (head ? head.lastHash : 'MISSING_HEAD') : last.chainHash;
  return { state: { chain, lastHash, reconciliation: status as ChainReconciliation, ...(anchored ? { anchor: { index: first.chainIndex, previousHash: first.previousHash } } : {}) }, head, status, last };
}

/** Current live chain view: entries inside the retention period, reconciled against the persisted head. */
async function loadChainState(nowMs: number = Date.now()): Promise<ChainState | null> {
  return (await loadReconciled(nowMs)).state;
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
  appendedUtc: string,
  extra?: { snapshotKey?: string; kind?: ChainPayloadKind }
): Promise<SnapshotHashChain> {
  // G06 kind switch: the default (no kind) is the shipped snapshot path, unchanged. RUN_MANIFEST registers a governance run manifest with the same hash formula.
  const kind: ChainPayloadKind = extra?.kind ?? 'SNAPSHOT';
  let snapshotPayload: { schemaVersion: string; ruleSetVersion: string };
  if (kind === 'SNAPSHOT') {
    // Validate snapshot payload — throws on incomplete input
    validateSnapshotPayload(payload);
    snapshotPayload = payload as SnapshotPayload;
  } else if (kind === 'RUN_MANIFEST') {
    validateRunManifestChainPayload(payload);
    if (typeof extra?.snapshotKey !== 'string' || extra.snapshotKey.length === 0) throw new Error('[FT_ECL_ENGINE:HASH_CHAIN_V1] FAIL-CLOSED: a run manifest registration must name its manifest key');
    snapshotPayload = { schemaVersion: RUN_MANIFEST_CHAIN_SCHEMA, ruleSetVersion: RUN_MANIFEST_CHAIN_RULESET };
  } else {
    throw new Error('[FT_ECL_ENGINE:HASH_CHAIN_V1] FAIL-CLOSED: unknown chain payload kind');
  }

  if (typeof appendedUtc !== 'string' || appendedUtc.length === 0) {
    throw new Error(
      '[FT_ECL_ENGINE:HASH_CHAIN_V1] FAIL-CLOSED: appendedUtc must be a non-empty ISO string'
    );
  }

  const nowMs = Date.now();
  const hashed = kind === 'SNAPSHOT' ? snapshotPayload : payload;
  const snapshotHash = sha256Hex(hashed);
  for (let attempt = 0; attempt < APPEND_ATTEMPTS; attempt++) {
    const { head, status, last } = await loadReconciled(nowMs);
    if (status === 'INCONSISTENT') {
      throw new Error('[FT_ECL_ENGINE:HASH_CHAIN_V1] FAIL-CLOSED: the stored chain is inconsistent with its head; no entry was appended');
    }
    if (status === 'INCOMPLETE_APPEND_RECOVERABLE' && last) {
      // Complete the interrupted append: the entry links to the persisted head (or is the first entry), so the head is advanced to it.
      await kvs.set(CHAIN_HEAD_KEY, { lastIndex: last.chainIndex, lastHash: last.chainHash }, { ttl: CHAIN_TTL });
    }
    const lastIndex = last ? last.chainIndex : head ? head.lastIndex : -1;
    const previousHash = last ? last.chainHash : head ? head.lastHash : GENESIS_HASH;
    const newChainIndex = lastIndex + 1;
    const chainHash = sha256Hex({ previousHash, snapshotPayload: hashed });
    const newEntry: SnapshotHashChain = {
      chainIndex: newChainIndex,
      snapshotHash,
      previousHash,
      chainHash,
      appendedUtc,
      schemaVersion: snapshotPayload.schemaVersion,
      ruleSetVersion: snapshotPayload.ruleSetVersion,
      ...(typeof extra?.snapshotKey === 'string' ? { snapshotKey: extra.snapshotKey } : {}),
      ...(kind === 'RUN_MANIFEST' ? { kind: 'RUN_MANIFEST' as const } : {}),
    };
    try {
      // Atomic claim of the next index: exactly one concurrent appender can create this record.
      await kvs.set(chainEntryKey(newChainIndex), newEntry, { keyPolicy: 'FAIL_IF_EXISTS', ttl: CHAIN_TTL });
    } catch (claimErr: any) {
      if (!isAlreadyExists(claimErr)) throw claimErr;   // network, quota, permission: fail closed, do not treat as a lost race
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

/** Live (unexpired) chain entries in index order, reconciled against nothing: a plain read for adapters (registration lookup, reconciliation, anchor verification). Throws if storage fails. */
export async function listLiveChainEntries(nowMs: number = Date.now()): Promise<SnapshotHashChain[]> {
  return loadLiveEntries(nowMs);
}

/**
 * Completes an interrupted append (an entry written, the head not yet): the head is advanced to the last live entry when that entry links to the persisted head or is the
 * first entry from genesis (the same recoverable state appendToChain repairs). Returns the reconciliation status; an INCONSISTENT chain is reported, never repaired.
 */
export async function repairChainHead(nowMs: number = Date.now()): Promise<ChainReconciliation | 'EMPTY'> {
  const { status, last } = await loadReconciled(nowMs);
  if (status === 'INCOMPLETE_APPEND_RECOVERABLE' && last) await kvs.set(CHAIN_HEAD_KEY, { lastIndex: last.chainIndex, lastHash: last.chainHash }, { ttl: CHAIN_TTL });
  return status;
}

/** Chain retention in milliseconds (entries expire this long after `appendedUtc`). */
export const CHAIN_RETENTION_MS = RETENTION_MS;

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
