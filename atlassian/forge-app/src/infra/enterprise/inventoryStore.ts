/**
 * Versioned inventory snapshots in storage:app (R68 objective 4000, X02). A snapshot is ONE POLICY_EVAL governance record (create-only, hash-linked to its predecessor through the record's
 * `supersedes` pointer, validated like every governance record: bounded, JSON-safe, identifier scan) plus ONE small create-only index entry under the reserved policy id
 * `_inventory-index` (the registered POLICY_VERSION family; authored ids cannot start with `_`). The index entry is the concurrency point: two writers of the same sequence collide on
 * it and the loser recomputes (it never overwrites). The field and trashed-field LISTS are packed by the existing sharded-evidence packer (`packChunks`: 192 KiB chunks, chunk hashes, dataset hash) and stored
 * create-only under the DATASET_CHUNK family BEFORE the record, so a record never references chunks that are not there. Chunks carry the raw-evidence TTL (90 days), records and the index 365 days: an older
 * version keeps its hashes but its lists read as RAW_EXPIRED. The delete-all tool removes every family. Nothing is edited in place.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { createGovernanceRecord, deriveIdempotencyKey, validateGovernanceRecord, type GovernanceRecord } from '../../domain/enterprise/governanceRecord';
import { KEY_FAMILIES, chunkKey, policyVersionKey, recordKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { datasetHashOf, packChunks, type BuiltChunk } from '../../domain/enterprise/shardedEvidence';
import { NO_ACTOR } from '../../domain/enterprise/actorRef';
import { canonicalJson, sha256Hex } from '../../domain/enterprise/canonical';
import { datasetIdFor, validateInventoryPayload, type DatasetRef, type FieldEntry, type InventoryPayload, type LoadedInventory, type TrashedEntry } from '../../domain/enterprise/inventory/inventory';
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

/** Reads one version: the record is validated like every governance record, then its lists are loaded chunk by chunk and verified against the recorded chunk hashes and dataset hash. */
export async function readSnapshot(kv: KvStore, e: IndexEntry): Promise<(LoadedInventory & { record: GovernanceRecord }) | null> {
  const v = validateGovernanceRecord(await kv.get(recordKey('POLICY_EVAL', e.recordId)));
  if (!v.ok || v.value.recordId !== e.recordId || v.value.contentHash !== e.contentHash || !validateInventoryPayload(v.value.payload)) return null;
  const payload = v.value.payload as unknown as InventoryPayload;
  const f = await loadList<FieldEntry>(kv, payload.fields.dataset), t = await loadList<TrashedEntry>(kv, payload.trashedFields.dataset);
  const listsState = f === 'INTEGRITY_FAILED' || t === 'INTEGRITY_FAILED' ? 'INTEGRITY_FAILED' : f === 'RAW_EXPIRED' || t === 'RAW_EXPIRED' ? 'RAW_EXPIRED' : 'LOADED';
  return { record: v.value, payload, fields: Array.isArray(f) ? f : null, trashed: Array.isArray(t) ? t : null, listsState };
}
async function loadList<T>(kv: KvStore, ref: DatasetRef | null): Promise<T[] | 'RAW_EXPIRED' | 'INTEGRITY_FAILED'> {
  if (ref === null) return [];
  const out: T[] = []; const refs: DatasetRef['chunks'][number][] = [];
  for (const c of ref.chunks) {
    const v = await kv.get(chunkKey(ref.datasetId, c.index));
    if (v === undefined) return 'RAW_EXPIRED';
    const text = canonicalJson(v);
    if (sha256Hex(text) !== c.sha256 || !Array.isArray((v as { items?: unknown }).items)) return 'INTEGRITY_FAILED';
    out.push(...((v as { items: T[] }).items)); refs.push(c);
  }
  return datasetHashOf(refs) === ref.datasetHash ? out : 'INTEGRITY_FAILED';
}

export type SaveResult = { status: 'CREATED' | 'REPLAY'; seq: number; recordId: string; contentHash: string } | { status: 'REFUSED'; code: 'HISTORY_LIMIT' | 'RECORD_INVALID' | 'CONFLICT'; detail: string[] };

export interface InventoryLists { readonly fields: readonly FieldEntry[] | null; readonly trashed: readonly TrashedEntry[] | null }
const byId = <T extends { i: string }>(a: readonly T[]): T[] => { const m = new Map<string, T>(); for (const x of a) if (!m.has(x.i)) m.set(x.i, x); return [...m.values()].sort((p, q) => (p.i < q.i ? -1 : 1)); };

async function putChunks(kv: KvStore, id: string, chunks: readonly BuiltChunk[]): Promise<void> {
  for (const c of chunks) {
    try { await kv.set(chunkKey(id, c.ref.index), JSON.parse(c.text), { ttl: ttlFor('DATASET_CHUNK'), failIfExists: true }); } catch (e) {
      if (!isAlreadyExists(e)) throw e;
      if (sha256Hex(canonicalJson(await kv.get(chunkKey(id, c.ref.index)))) !== c.ref.sha256) throw new Error('INVENTORY_CHUNK_CONFLICT');   // same id, different bytes: never overwritten
    }
  }
}
async function packAndStore(kv: KvStore, id: string, items: readonly unknown[]): Promise<{ ok: true; ref: DatasetRef | null } | { ok: false; errors: string[] }> {
  if (items.length === 0) return { ok: true, ref: null };
  const p = packChunks(id, items); if (!p.ok) return { ok: false, errors: p.errors };
  await putChunks(kv, id, p.chunks);
  const refs = p.chunks.map((c) => c.ref);
  return { ok: true, ref: { datasetId: id, datasetHash: datasetHashOf(refs), chunks: refs } };
}

/** Saves the next version. `build(seq, refs)` returns the payload for that sequence, given the stored list datasets. Replay of the same `clientRequestId` returns the existing snapshot. */
export async function saveSnapshot(kv: KvStore, i: { clientRequestId: string; nowIso: string; lists: InventoryLists; build: (seq: number, refs: { fields: DatasetRef | null; trashed: DatasetRef | null }) => InventoryPayload }): Promise<SaveResult> {
  const rh = requestHashOf(i.clientRequestId);
  const fieldItems = i.lists.fields === null ? null : byId(i.lists.fields), trashedItems = i.lists.trashed === null ? null : byId(i.lists.trashed);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { entries } = await listIndex(kv);
    const prior = entries.find((e) => e.requestHash === rh);
    if (prior) return { status: 'REPLAY', seq: prior.seq, recordId: prior.recordId, contentHash: prior.contentHash };
    if (entries.length >= MAX_SNAPSHOTS) return { status: 'REFUSED', code: 'HISTORY_LIMIT', detail: ['INVENTORY_HISTORY_LIMIT'] };
    const last = entries.length > 0 ? entries[entries.length - 1] : null;
    const seq = (last?.seq ?? 0) + 1;
    const fr = await packAndStore(kv, datasetIdFor(seq, rh, 'fields'), fieldItems ?? []); if (fr.ok === false) return { status: 'REFUSED', code: 'RECORD_INVALID', detail: fr.errors.slice(0, 3) };
    const tr = await packAndStore(kv, datasetIdFor(seq, rh, 'trashedFields'), trashedItems ?? []); if (tr.ok === false) return { status: 'REFUSED', code: 'RECORD_INVALID', detail: tr.errors.slice(0, 3) };
    const created = createGovernanceRecord({
      kind: 'POLICY_EVAL', idempotencyKey: deriveIdempotencyKey('POLICY_EVAL', ['inventory', String(seq), rh]), createdAtUtc: i.nowIso, actor: NO_ACTOR,
      payload: i.build(seq, { fields: fr.ref, trashed: tr.ref }) as unknown as { [k: string]: unknown }, supersedes: last ? { recordId: last.recordId, contentHash: last.contentHash } : null,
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
