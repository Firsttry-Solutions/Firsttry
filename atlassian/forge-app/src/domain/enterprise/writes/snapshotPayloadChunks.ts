/**
 * CHUNKED PAYLOAD CONTRACT of a configuration snapshot (R77, owner decision 3: "a digest-only record is not a backup"). PURE: no I/O, no clock, no @forge import. It REUSES the shared chunk engine
 * (shardedEvidence.ts `packChunks` / `datasetHashOf` / `ChunkRef`, the 192 KiB chunk budget under the 240 KiB KVS value limit) and the per-object descriptor digest of snapshotProvenance.ts; it adds no second chunk format.
 *
 * LAYERS OF INTEGRITY (outermost first):
 *   signature (Ed25519, purpose config-snapshot-v1)  ->  header digest (covers `payloadManifest.digest`)  ->  manifest digest (covers every chunk's byte length and sha256 and the dataset hash over the ordered chunk hashes)
 *   ->  chunk sha256 / byte length  ->  per-object `descriptorDigest` inside the chunk  ->  the descriptor digest SEALED in the header for that object.
 * So a flipped byte, a truncated or missing chunk, a swapped chunk, a re-ordered chunk, a manifest replaced together with its chunks, an object added or removed, and a payload swapped together with its stored digest are each refused with a
 * distinct typed code (SNAPSHOT_PAYLOAD_*), and none of them is ever returned as data.
 * WRITE ORDER (snapshotCollector.ts): chunks, then the manifest, then the signed header LAST (a header implies its manifest implies its chunks).
 * SIZE LIMITS: one descriptor at most SNAPSHOT_MAX_DESCRIPTOR_BYTES (an object that would not fit is left out and its dataset is PARTIAL: it can then never be restored from); one snapshot at most SNAPSHOT_MAX_PAYLOAD_CHUNKS chunks
 * (otherwise nothing is stored: SNAPSHOT_PAYLOAD_TOO_LARGE, never a silently shortened snapshot).
 * PERSON DATA: refused on write and again on read (same detector as the header: snapshotPersonDataIn).
 */
import { byteLength, canonicalJson, isJsonSafe, sha256Hex } from '../canonical';
import { CHUNK_BYTE_BUDGET, datasetHashOf, packChunks, type BuiltChunk, type ChunkRef } from '../shardedEvidence';
import { KVS_VALUE_BUDGET_BYTES } from '../valueBudget';
import { descriptorDigestOf, snapshotPersonDataIn, type SnapshotPayloadManifestRef, type SnapshotRecord } from './snapshotProvenance';

export const PAYLOAD_MANIFEST_SCHEMA = 'ft.configSnapshotPayloadManifest@1' as const;
export const PAYLOAD_MANIFEST_DIGEST_DOMAIN = 'ft-config-snapshot-payload-manifest:v1\n' as const;
export const SNAPSHOT_MAX_DESCRIPTOR_BYTES = 32 * 1024;
export const SNAPSHOT_MAX_PAYLOAD_CHUNKS = 64;
const HEX64 = /^[0-9a-f]{64}$/;

export interface PayloadItem { readonly ref: string; readonly descriptor: unknown; readonly descriptorDigest: string }
export interface PayloadManifestBody {
  readonly schema: typeof PAYLOAD_MANIFEST_SCHEMA; readonly snapshotId: string; readonly tenantScope: string; readonly datasetId: string;
  readonly objectCount: number; readonly chunkCount: number; readonly totalBytes: number; readonly chunks: readonly ChunkRef[]; readonly datasetHash: string;
}
export interface PayloadManifest extends PayloadManifestBody { readonly digest: string }
export interface BuiltPayloads { readonly chunks: readonly BuiltChunk[]; readonly manifest: PayloadManifest; readonly ref: SnapshotPayloadManifestRef }
export type PayloadRefusal = { readonly ok: false; readonly code: string; readonly detail?: string };
const refuse = (code: string, detail?: string): PayloadRefusal => (detail === undefined ? { ok: false, code } : { ok: false, code, detail });

/** Stable per-snapshot chunk-set id (the shared chunk envelope carries it). */
export const payloadDatasetIdOf = (tenantScope: string, snapshotId: string): string => `ds_${sha256Hex(`ft-snapshot-payload-set:v1\n${tenantScope}\n${snapshotId}`).slice(0, 32)}`;
export const payloadManifestDigestOf = (body: PayloadManifestBody): string => sha256Hex(PAYLOAD_MANIFEST_DIGEST_DOMAIN + canonicalJson(body));
/** True when one descriptor, with its ref, fits the per-object size limit. */
export const descriptorFits = (ref: string, descriptor: unknown): boolean => byteLength(canonicalJson({ descriptor, ref })) <= SNAPSHOT_MAX_DESCRIPTOR_BYTES;

export function buildPayloadChunks(tenantScope: string, snapshotId: string, payloads: readonly { readonly ref: string; readonly descriptor: unknown }[]): { ok: true; built: BuiltPayloads } | PayloadRefusal {
  const items: PayloadItem[] = [];
  for (const p of payloads) {
    if (!isJsonSafe(p) || p.descriptor === undefined || snapshotPersonDataIn(p)) return refuse('SNAPSHOT_PAYLOAD_NOT_STORABLE', p.ref);
    if (!descriptorFits(p.ref, p.descriptor)) return refuse('SNAPSHOT_PAYLOAD_DESCRIPTOR_TOO_LARGE', p.ref);
    items.push({ ref: p.ref, descriptor: p.descriptor, descriptorDigest: descriptorDigestOf(tenantScope, p.ref, p.descriptor) });
  }
  const datasetId = payloadDatasetIdOf(tenantScope, snapshotId);
  // A chunk is STORED as a string value, which the platform measures serialised: every quote and backslash of the chunk text is escaped (up to twice the text size). Pack at the full budget; if any chunk would not fit
  // as a stored value, pack again at half the budget (twice the text size is then still inside the value limit). Never a chunk the store would have to refuse at write time.
  const storedFits = (cs: readonly BuiltChunk[]): boolean => cs.every((c) => byteLength(JSON.stringify(c.text)) <= KVS_VALUE_BUDGET_BYTES);
  let packed = items.length === 0 ? { ok: true as const, chunks: [] as BuiltChunk[] } : packChunks(datasetId, items);
  if (packed.ok && !storedFits(packed.chunks)) packed = packChunks(datasetId, items, 0, CHUNK_BYTE_BUDGET / 2);
  if (!packed.ok) return refuse('SNAPSHOT_PAYLOAD_TOO_LARGE', packed.errors[0]);
  if (packed.chunks.length > SNAPSHOT_MAX_PAYLOAD_CHUNKS) return refuse('SNAPSHOT_PAYLOAD_TOO_LARGE', `CHUNKS_${packed.chunks.length}`);
  const refs = packed.chunks.map((c) => c.ref);
  const body: PayloadManifestBody = { schema: PAYLOAD_MANIFEST_SCHEMA, snapshotId, tenantScope, datasetId, objectCount: items.length, chunkCount: refs.length, totalBytes: refs.reduce((a, r) => a + r.byteLength, 0), chunks: refs, datasetHash: datasetHashOf(refs) };
  const manifest: PayloadManifest = { ...body, digest: payloadManifestDigestOf(body) };
  return { ok: true, built: { chunks: packed.chunks, manifest, ref: { digest: manifest.digest, objectCount: manifest.objectCount, chunkCount: manifest.chunkCount, totalBytes: manifest.totalBytes } } };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

/** Shape and self-consistency of a stored manifest (no chunk is read). */
export function parsePayloadManifest(raw: unknown): { ok: true; manifest: PayloadManifest } | PayloadRefusal {
  const bad = (d: string) => refuse('SNAPSHOT_PAYLOAD_MANIFEST_MALFORMED', d);
  if (!isObj(raw) || !isJsonSafe(raw)) return bad('NOT_A_MANIFEST');
  const allowed = ['schema', 'snapshotId', 'tenantScope', 'datasetId', 'objectCount', 'chunkCount', 'totalBytes', 'chunks', 'datasetHash', 'digest'];
  if (Object.keys(raw).length !== allowed.length || Object.keys(raw).some((k) => !allowed.includes(k))) return bad('FIELDS');
  if (raw.schema !== PAYLOAD_MANIFEST_SCHEMA) return bad('SCHEMA');
  if (typeof raw.snapshotId !== 'string' || typeof raw.tenantScope !== 'string' || !HEX64.test(raw.tenantScope) || typeof raw.datasetId !== 'string' || !/^ds_[0-9a-f]{32}$/.test(raw.datasetId)) return bad('IDENTITY');
  if (!isInt(raw.objectCount) || !isInt(raw.chunkCount) || !isInt(raw.totalBytes) || raw.chunkCount > SNAPSHOT_MAX_PAYLOAD_CHUNKS) return bad('COUNTS');
  if (typeof raw.datasetHash !== 'string' || !HEX64.test(raw.datasetHash) || typeof raw.digest !== 'string' || !HEX64.test(raw.digest)) return bad('HASHES');
  if (!Array.isArray(raw.chunks) || raw.chunks.length !== raw.chunkCount) return bad('CHUNK_COUNT');
  let bytes = 0; let count = 0;
  for (let i = 0; i < raw.chunks.length; i += 1) {
    const c = raw.chunks[i];
    if (!isObj(c) || Object.keys(c).length !== 4 || c.index !== i || !isInt(c.byteLength) || c.byteLength < 1 || c.byteLength > CHUNK_BYTE_BUDGET || typeof c.sha256 !== 'string' || !HEX64.test(c.sha256) || !isInt(c.count) || c.count < 1) return bad(`CHUNK_REF_${i}`);
    bytes += c.byteLength; count += c.count;
  }
  if (bytes !== raw.totalBytes) return bad('TOTAL_BYTES');
  if (count !== raw.objectCount) return bad('OBJECT_COUNT');
  const m = raw as unknown as PayloadManifest;
  if (datasetHashOf(m.chunks) !== m.datasetHash) return refuse('SNAPSHOT_PAYLOAD_MANIFEST_DIGEST_MISMATCH', 'DATASET_HASH');
  const { digest, ...body } = m;
  if (payloadManifestDigestOf(body as PayloadManifestBody) !== digest) return refuse('SNAPSHOT_PAYLOAD_MANIFEST_DIGEST_MISMATCH', 'MANIFEST_CONTENT');
  return { ok: true, manifest: m };
}

export interface VerifiedPayloads { readonly byRef: ReadonlyMap<string, unknown>; readonly objectCount: number; readonly chunkCount: number; readonly totalBytes: number }

/**
 * Read-back verification of a snapshot's complete payload set against the (already provenance-checked or at least digest-checked) HEADER. `chunkTexts[i]` is the stored text of chunk i (null = not found).
 * The header's sealed `payloadManifest.digest`, every chunk, every item and the header's own per-object digests must all agree. Anything else is a typed refusal; nothing partial is returned.
 */
export function verifyPayloadChunks(header: SnapshotRecord, manifestRaw: unknown, chunkTexts: readonly (string | null | undefined)[]): { ok: true; payloads: VerifiedPayloads } | PayloadRefusal {
  const sealed = header.payloadManifest;
  if (sealed === undefined) return refuse('SNAPSHOT_PAYLOAD_MANIFEST_MISSING', 'HEADER_HAS_NO_PAYLOAD_MANIFEST');   // a digest-only header is not a backup
  if (manifestRaw === undefined || manifestRaw === null) return refuse('SNAPSHOT_PAYLOAD_MANIFEST_MISSING');
  const pm = parsePayloadManifest(manifestRaw); if ('code' in pm) return pm;
  const m = pm.manifest;
  if (m.digest !== sealed.digest) return refuse('SNAPSHOT_PAYLOAD_MANIFEST_DIGEST_MISMATCH', 'NOT_THE_SEALED_MANIFEST');
  if (m.snapshotId !== header.snapshotId || m.tenantScope !== header.tenantScope) return refuse('SNAPSHOT_PAYLOAD_MANIFEST_MALFORMED', 'NOT_THIS_SNAPSHOT');
  if (m.objectCount !== sealed.objectCount || m.chunkCount !== sealed.chunkCount || m.totalBytes !== sealed.totalBytes) return refuse('SNAPSHOT_PAYLOAD_MANIFEST_DIGEST_MISMATCH', 'SEALED_COUNTS');
  const expectedObjects = header.datasets.reduce((a, d) => a + d.objects.length, 0);
  if (m.objectCount !== expectedObjects) return refuse('SNAPSHOT_PAYLOAD_MISSING', `OBJECT_COUNT_${m.objectCount}_NOT_${expectedObjects}`);
  const byRef = new Map<string, unknown>(); let seen = 0;
  for (const c of m.chunks) {
    const text = chunkTexts[c.index];
    if (text === undefined || text === null) return refuse('SNAPSHOT_PAYLOAD_CHUNK_MISSING', String(c.index));
    if (typeof text !== 'string') return refuse('SNAPSHOT_PAYLOAD_CHUNK_MALFORMED', String(c.index));
    const bytes = byteLength(text);
    if (bytes < c.byteLength) return refuse('SNAPSHOT_PAYLOAD_CHUNK_TRUNCATED', String(c.index));
    if (bytes !== c.byteLength || sha256Hex(text) !== c.sha256) return refuse('SNAPSHOT_PAYLOAD_CHUNK_DIGEST_MISMATCH', String(c.index));
    let env: unknown; try { env = JSON.parse(text); } catch { return refuse('SNAPSHOT_PAYLOAD_CHUNK_MALFORMED', String(c.index)); }
    if (!isObj(env) || env.datasetId !== m.datasetId || env.index !== c.index || env.schemaVersion !== 1 || !Array.isArray(env.items) || env.items.length !== c.count || !isJsonSafe(env)) return refuse('SNAPSHOT_PAYLOAD_CHUNK_MALFORMED', String(c.index));
    if (snapshotPersonDataIn(env)) return refuse('SNAPSHOT_CONTAINS_PERSON_DATA', 'PAYLOAD');
    for (const it of env.items) {
      if (!isObj(it) || Object.keys(it).length !== 3 || typeof it.ref !== 'string' || it.descriptor === undefined || typeof it.descriptorDigest !== 'string') return refuse('SNAPSHOT_PAYLOAD_CHUNK_MALFORMED', String(c.index));
      if (byRef.has(it.ref)) return refuse('SNAPSHOT_PAYLOAD_MALFORMED', it.ref);
      if (descriptorDigestOf(header.tenantScope, it.ref, it.descriptor) !== it.descriptorDigest) return refuse('SNAPSHOT_PAYLOAD_DIGEST_MISMATCH', it.ref);
      byRef.set(it.ref, it.descriptor); seen += 1;
    }
  }
  if (seen !== m.objectCount) return refuse('SNAPSHOT_PAYLOAD_MISSING', 'ITEM_COUNT');
  for (const d of header.datasets) for (const o of d.objects) {
    if (!byRef.has(o.ref)) return refuse('SNAPSHOT_PAYLOAD_MISSING', o.ref);
    if (descriptorDigestOf(header.tenantScope, o.ref, byRef.get(o.ref)) !== o.descriptorDigest) return refuse('SNAPSHOT_PAYLOAD_DIGEST_MISMATCH', o.ref);   // payload and its stored digest swapped together: the sealed digest still refuses it
  }
  if (byRef.size !== expectedObjects) return refuse('SNAPSHOT_PAYLOAD_MALFORMED', 'UNRECORDED_OBJECT');
  return { ok: true, payloads: { byRef, objectCount: m.objectCount, chunkCount: m.chunkCount, totalBytes: m.totalBytes } };
}
