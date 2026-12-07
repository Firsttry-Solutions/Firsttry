/**
 * Versioned inventory snapshots in storage:app (R68 objective 4000, X02). A snapshot is ONE POLICY_EVAL governance record (create-only, hash-linked to its predecessor through the record's
 * `supersedes` pointer, validated like every governance record: bounded, JSON-safe, identifier scan) plus ONE small create-only index entry under the reserved policy id
 * `_inventory-index` (the registered POLICY_VERSION family; authored ids cannot start with `_`). The index entry is the concurrency point: two writers of the same sequence collide on
 * it and the loser recomputes (it never overwrites). Retention is the family TTL (365 days at most); the delete-all tool removes both families. Nothing is edited in place.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { createGovernanceRecord, deriveIdempotencyKey, validateGovernanceRecord, type GovernanceRecord } from '../../domain/enterprise/governanceRecord';
import { KEY_FAMILIES, policyVersionKey, recordKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { NO_ACTOR } from '../../domain/enterprise/actorRef';
import { sha256Hex } from '../../domain/enterprise/canonical';
import { validateInventoryPayload, type InventoryPayload } from '../../domain/enterprise/inventory/inventory';
import { isAlreadyExists } from '../kvlock';

export const INVENTORY_INDEX_ID = '_inventory-index';
export const MAX_SNAPSHOTS = 200;
export interface IndexEntry { readonly seq: number; readonly recordId: string; readonly contentHash: string; readonly createdAtUtc: string; readonly requestHash: string }
const indexKey = (seq: number) => policyVersionKey(INVENTORY_INDEX_ID, seq);
const validEntry = (e: unknown): e is IndexEntry => !!e && typeof e === 'object' && Number.isInteger((e as IndexEntry).seq) && /^pev_[0-9a-f]{32}$/.test((e as IndexEntry).recordId) && /^[0-9a-f]{64}$/.test((e as IndexEntry).contentHash)
  && typeof (e as IndexEntry).createdAtUtc === 'string' && /^[0-9a-f]{64}$/.test((e as IndexEntry).requestHash);
export const requestHashOf = (clientRequestId: string): string => sha256Hex(`ft-inventory-request:v1:${clientRequestId}`);

/** The index entries, oldest first (bounded). Entries that fail validation are skipped and reported. */
export async function listIndex(kv: KvStore): Promise<{ entries: IndexEntry[]; invalid: number; truncated: boolean }> {
  const prefix = `${KEY_FAMILIES.POLICY_VERSION.prefix}${INVENTORY_INDEX_ID}:`;
  const keys: string[] = []; let cursor: string | null = null;
  do { const pg = await kv.list(prefix, cursor, 50); keys.push(...pg.keys); cursor = pg.nextCursor; } while (cursor !== null && keys.length <= MAX_SNAPSHOTS);
  keys.sort();
  const entries: IndexEntry[] = []; let invalid = 0;
  for (const k of keys.slice(0, MAX_SNAPSHOTS)) { const v = await kv.get(k); if (validEntry(v)) entries.push(v); else invalid++; }
  return { entries, invalid, truncated: keys.length > MAX_SNAPSHOTS };
}

export async function readSnapshot(kv: KvStore, e: IndexEntry): Promise<{ record: GovernanceRecord; payload: InventoryPayload } | null> {
  const v = validateGovernanceRecord(await kv.get(recordKey('POLICY_EVAL', e.recordId)));
  if (!v.ok || v.value.recordId !== e.recordId || v.value.contentHash !== e.contentHash || !validateInventoryPayload(v.value.payload)) return null;
  return { record: v.value, payload: v.value.payload as unknown as InventoryPayload };
}

export type SaveResult = { status: 'CREATED' | 'REPLAY'; seq: number; recordId: string; contentHash: string } | { status: 'REFUSED'; code: 'HISTORY_LIMIT' | 'RECORD_INVALID' | 'CONFLICT'; detail: string[] };

/** Saves the next version. `build(seq)` returns the payload for that sequence. Replay of the same `clientRequestId` against the newest entries returns the existing snapshot. */
export async function saveSnapshot(kv: KvStore, i: { clientRequestId: string; nowIso: string; build: (seq: number) => InventoryPayload }): Promise<SaveResult> {
  const rh = requestHashOf(i.clientRequestId);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { entries } = await listIndex(kv);
    const prior = entries.find((e) => e.requestHash === rh);
    if (prior) return { status: 'REPLAY', seq: prior.seq, recordId: prior.recordId, contentHash: prior.contentHash };
    if (entries.length >= MAX_SNAPSHOTS) return { status: 'REFUSED', code: 'HISTORY_LIMIT', detail: ['INVENTORY_HISTORY_LIMIT'] };
    const last = entries.length > 0 ? entries[entries.length - 1] : null;
    const seq = (last?.seq ?? 0) + 1;
    const created = createGovernanceRecord({
      kind: 'POLICY_EVAL', idempotencyKey: deriveIdempotencyKey('POLICY_EVAL', ['inventory', String(seq), rh]), createdAtUtc: i.nowIso, actor: NO_ACTOR,
      payload: i.build(seq) as unknown as { [k: string]: unknown }, supersedes: last ? { recordId: last.recordId, contentHash: last.contentHash } : null,
    });
    if (!created.ok) return { status: 'REFUSED', code: 'RECORD_INVALID', detail: created.errors.slice(0, 3) };
    const rec = created.value;
    try { await kv.set(recordKey('POLICY_EVAL', rec.recordId), rec, { ttl: ttlFor('POLICY_EVAL'), failIfExists: true }); } catch (e) { if (!isAlreadyExists(e)) throw e; }
    try { await kv.set(indexKey(seq), { seq, recordId: rec.recordId, contentHash: rec.contentHash, createdAtUtc: i.nowIso, requestHash: rh } satisfies IndexEntry, { ttl: ttlFor('POLICY_VERSION'), failIfExists: true }); }
    catch (e) { if (isAlreadyExists(e)) continue; throw e; }   // another writer took this sequence: recompute from the new index
    return { status: 'CREATED', seq, recordId: rec.recordId, contentHash: rec.contentHash };
  }
  return { status: 'REFUSED', code: 'CONFLICT', detail: ['INVENTORY_SEQUENCE_CONFLICT'] };
}
