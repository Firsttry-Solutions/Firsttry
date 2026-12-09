/**
 * Versioned inventory snapshots in storage:app (R68 objective 4000, XP02). A snapshot is ONE POLICY_EVAL governance record (create-only, hash-linked to its predecessor through the record's
 * `supersedes` pointer, validated like every governance record: bounded, JSON-safe, identifier scan) plus ONE small create-only index entry under the reserved policy id
 * `_inventory-index` (the registered POLICY_VERSION family; authored ids cannot start with `_`). The index entry is the concurrency point: two writers of the same sequence collide on
 * it and the loser recomputes (it never overwrites). The field and trashed-field LISTS are packed by the existing sharded-evidence packer (`packChunks`: 192 KiB chunks, chunk hashes, dataset hash) and stored
 * create-only under the DATASET_CHUNK family BEFORE the record, so a record never references chunks that are not there. Chunks carry the raw-evidence TTL (90 days), records and the index 365 days: an older
 * version keeps its hashes but its lists read as RAW_EXPIRED. The delete-all tool removes every family. Nothing is edited in place.
 */
import type { KvStore } from '../../domain/enterprise/kvPort';
import { createGovernanceRecord, deriveIdempotencyKey, validateGovernanceRecord, type GovernanceRecord } from '../../domain/enterprise/governanceRecord';
import { KEY_FAMILIES, chunkKey, policyVersionKey, recordKey, ttlFor } from '../../domain/enterprise/storageKeys';
import { datasetHashOf, packChunks, type BuiltChunk, type ChunkRef } from '../../domain/enterprise/shardedEvidence';
import { NO_ACTOR } from '../../domain/enterprise/actorRef';
import { canonicalJson, sha256Hex } from '../../domain/enterprise/canonical';
import { validateInventoryPayload, type DatasetRef, type FieldEntry, type GroupEntry, type IssueTypeEntry, type InventoryPayload, type LoadedInventory, type TrashedEntry } from '../../domain/enterprise/inventory/inventory';
import { isAlreadyExists } from '../kvlock';

export const INVENTORY_INDEX_ID = '_inventory-index';
export const MAX_SNAPSHOTS = 200;
export interface IndexEntry { readonly seq: number; readonly recordId: string; readonly contentHash: string; readonly createdAtUtc: string; readonly requestHash: string; readonly coverage?: Readonly<Record<string, string>> }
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
  const g = payload.catalogs ? await loadList<GroupEntry>(kv, payload.catalogs.groupCatalogue.dataset) : null, it = payload.catalogs ? await loadList<IssueTypeEntry>(kv, payload.catalogs.issueTypes.dataset) : null;
  const all = [f, t, g, it];
  const listsState = all.includes('INTEGRITY_FAILED') ? 'INTEGRITY_FAILED' : all.includes('RAW_EXPIRED') ? 'RAW_EXPIRED' : 'LOADED';
  return { record: v.value, payload, fields: Array.isArray(f) ? f : null, trashed: Array.isArray(t) ? t : null, groupCatalogue: Array.isArray(g) ? g : null, issueTypes: Array.isArray(it) ? it : null, listsState };
}
/** Raw list as stored (duplicates kept, so the recorded chunk hashes can be re-derived); null reasons are the same as for `loadList`. */
export async function loadListRaw<T>(kv: KvStore, ref: DatasetRef | null): Promise<T[] | 'RAW_EXPIRED' | 'INTEGRITY_FAILED'> {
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
async function loadList<T>(kv: KvStore, ref: DatasetRef | null): Promise<T[] | 'RAW_EXPIRED' | 'INTEGRITY_FAILED'> {
  const raw = await loadListRaw<T>(kv, ref);
  if (typeof raw === 'string') return raw;
  const seen = new Set<string>();   // a read resumed across invocations can see an entry twice when the site changed between pages: the first one wins
  return raw.filter((x) => { const id = (x as unknown as { i: string }).i; if (seen.has(id)) return false; seen.add(id); return true; });
}

export type SaveResult = { status: 'CREATED' | 'REPLAY'; seq: number; recordId: string; contentHash: string } | { status: 'REFUSED'; code: 'HISTORY_LIMIT' | 'RECORD_INVALID' | 'CONFLICT'; detail: string[] };

export async function putChunks(kv: KvStore, id: string, chunks: readonly BuiltChunk[]): Promise<void> {
  for (const c of chunks) {
    try { await kv.set(chunkKey(id, c.ref.index), JSON.parse(c.text), { ttl: ttlFor('DATASET_CHUNK'), failIfExists: true }); } catch (e) {
      if (!isAlreadyExists(e)) throw e;
      if (sha256Hex(canonicalJson(await kv.get(chunkKey(id, c.ref.index)))) !== c.ref.sha256) throw new Error('INVENTORY_CHUNK_CONFLICT');   // same id, different bytes: never overwritten
    }
  }
}
/** Packs a batch of items as the NEXT chunks of a dataset (indexes continue from `startIndex`) and stores them create-only; an equal replay of the same batch is a success. */
export async function appendBatch(kv: KvStore, id: string, items: readonly unknown[], startIndex: number): Promise<{ ok: true; refs: ChunkRef[] } | { ok: false; errors: string[] }> {
  if (items.length === 0) return { ok: true, refs: [] };
  const p = packChunks(id, items, startIndex); if (p.ok === false) return { ok: false, errors: p.errors };
  await putChunks(kv, id, p.chunks);
  return { ok: true, refs: p.chunks.map((c) => c.ref) };
}
export const refOf = (id: string, refs: readonly ChunkRef[]): DatasetRef | null => (refs.length === 0 ? null : { datasetId: id, datasetHash: datasetHashOf(refs), chunks: refs });

// ---- the resumable read: a draft is a chain of small create-only steps (a checkpoint per invocation) --------------------------------------------------------------------------------
export const MAX_DRAFT_STEPS = 80;
export interface DraftSide { readonly nextStartAt: number; readonly done: boolean; readonly count: number; readonly unreadable: number; readonly reason: string | null; readonly failures: number; readonly chunks: readonly ChunkRef[] }
export interface InventoryDraft { readonly schema: 'ft.inventory-draft@1'; readonly requestHash: string; readonly step: number; readonly startedAtUtc: string; readonly updatedAtUtc: string; readonly fields: DraftSide; readonly trashed: DraftSide; readonly groups?: DraftSide; readonly issueTypes?: DraftSide }
export const emptySide = (): DraftSide => ({ nextStartAt: 0, done: false, count: 0, unreadable: 0, reason: null, failures: 0, chunks: [] });
const draftId = (rh: string) => `_inventory-draft-${rh.slice(0, 24)}`;
const validSide = (x: unknown): x is DraftSide => !!x && typeof x === 'object' && Number.isInteger((x as DraftSide).nextStartAt) && (x as DraftSide).nextStartAt >= 0 && typeof (x as DraftSide).done === 'boolean' && Number.isInteger((x as DraftSide).count)
  && Number.isInteger((x as DraftSide).unreadable) && Number.isInteger((x as DraftSide).failures) && Array.isArray((x as DraftSide).chunks) && ((x as DraftSide).reason === null || typeof (x as DraftSide).reason === 'string');
const validDraft = (d: unknown, rh: string): d is InventoryDraft => !!d && typeof d === 'object' && (d as InventoryDraft).schema === 'ft.inventory-draft@1' && (d as InventoryDraft).requestHash === rh && Number.isInteger((d as InventoryDraft).step) && validSide((d as InventoryDraft).fields) && validSide((d as InventoryDraft).trashed)
  && ((d as InventoryDraft).groups === undefined || validSide((d as InventoryDraft).groups)) && ((d as InventoryDraft).issueTypes === undefined || validSide((d as InventoryDraft).issueTypes));
export async function readLatestDraft(kv: KvStore, rh: string): Promise<{ draft: InventoryDraft | null; invalid: boolean }> {
  const prefix = `${KEY_FAMILIES.POLICY_VERSION.prefix}${draftId(rh)}:`;
  let cursor: string | null = null, last: string | null = null;
  do { const pg = await kv.list(prefix, cursor, 50); for (const k of pg.keys) if (last === null || k > last) last = k; cursor = pg.nextCursor; } while (cursor !== null);
  if (last === null) return { draft: null, invalid: false };
  const v = await kv.get(last);
  return validDraft(v, rh) && policyVersionKey(draftId(rh), v.step) === last ? { draft: v, invalid: false } : { draft: null, invalid: true };
}
/** Create-only: two invocations that continue the same step collide and the loser writes nothing (its identical chunks were already an equal replay). */
export async function writeDraft(kv: KvStore, d: InventoryDraft): Promise<'WRITTEN' | 'CONFLICT'> {
  try { await kv.set(policyVersionKey(draftId(d.requestHash), d.step), d, { ttl: ttlFor('POLICY_VERSION'), failIfExists: true }); return 'WRITTEN'; } catch (e) { if (isAlreadyExists(e)) return 'CONFLICT'; throw e; }
}

/** Saves the next version over datasets that are ALREADY stored. Replay of the same `clientRequestId` returns the existing snapshot. */
/** Section states recorded in the index at save time (CR-01): lets the list say COMPLETE / PARTIAL without reading every version. Versions stored earlier have none (shown as legacy, never as complete). */
export const coverageOf = (p: InventoryPayload): Record<string, string> => ({ fields: p.fields.state, trashed: p.trashedFields.state, groups: p.catalogs?.groupCatalogue.state ?? 'UNKNOWN', issueTypes: p.catalogs?.issueTypes.state ?? 'UNKNOWN', schemes: p.catalogs?.schemes.state ?? 'UNKNOWN' });
export async function saveSnapshot(kv: KvStore, i: { clientRequestId: string; nowIso: string; build: (seq: number) => InventoryPayload }): Promise<SaveResult> {
  const rh = requestHashOf(i.clientRequestId);
  for (let attempt = 0; attempt < 3; attempt++) {
    const { entries } = await listIndex(kv);
    const prior = entries.find((e) => e.requestHash === rh);
    if (prior) return { status: 'REPLAY', seq: prior.seq, recordId: prior.recordId, contentHash: prior.contentHash };
    if (entries.length >= MAX_SNAPSHOTS) return { status: 'REFUSED', code: 'HISTORY_LIMIT', detail: ['INVENTORY_HISTORY_LIMIT'] };
    const last = entries.length > 0 ? entries[entries.length - 1] : null;
    const seq = (last?.seq ?? 0) + 1;
    const payload = i.build(seq);
    const created = createGovernanceRecord({
      kind: 'POLICY_EVAL', idempotencyKey: deriveIdempotencyKey('POLICY_EVAL', ['inventory', String(seq), rh]), createdAtUtc: i.nowIso, actor: NO_ACTOR,
      payload: payload as unknown as { [k: string]: unknown }, supersedes: last ? { recordId: last.recordId, contentHash: last.contentHash } : null,
    });
    if (!created.ok) return { status: 'REFUSED', code: 'RECORD_INVALID', detail: created.errors.slice(0, 3) };
    const rec = created.value;
    try { await kv.set(recordKey('POLICY_EVAL', rec.recordId), rec, { ttl: ttlFor('POLICY_EVAL'), failIfExists: true }); } catch (e) { if (!isAlreadyExists(e)) throw e; }
    try { await kv.set(indexKey(seq), { seq, recordId: rec.recordId, contentHash: rec.contentHash, createdAtUtc: i.nowIso, requestHash: rh, coverage: coverageOf(payload) } satisfies IndexEntry, { ttl: ttlFor('POLICY_VERSION'), failIfExists: true }); }
    catch (e) { if (isAlreadyExists(e)) continue; throw e; }   // another writer took this sequence: recompute from the new index
    return { status: 'CREATED', seq, recordId: rec.recordId, contentHash: rec.contentHash };
  }
  return { status: 'REFUSED', code: 'CONFLICT', detail: ['INVENTORY_SEQUENCE_CONFLICT'] };
}
