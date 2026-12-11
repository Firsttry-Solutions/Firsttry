/**
 * Configuration SNAPSHOT COLLECTOR (R77, owner decision 3). DOMAIN: pure orchestration over injected ports; no I/O of its own, no clock (`nowMs` is supplied), no @forge import. Default OFF (`ENTERPRISE_SNAPSHOT_COLLECTOR`
 * exact 'true'), ADMINISTRATOR only. It builds a signed, tenant/application/environment-bound snapshot (snapshotProvenance.ts) from a read-only SOURCE and writes it through a create-only SINK:
 *   1. every payload (one authorised configuration DESCRIPTOR per object: ids, names, counts) is packed into CHUNKS with the shared chunk engine (snapshotPayloadChunks.ts: per-chunk sha256 and byte length, a manifest with a dataset hash,
 *      the manifest digest sealed into the signed header). Order of writes: CHUNKS, then the MANIFEST, then the signed HEADER LAST, so a header never exists without its manifest and chunks (an interrupted run leaves unreferenced
 *      chunks that expire with their TTL; the header is what makes a snapshot visible). A digest-only record is NOT a backup: the payloads are the backup. A descriptor over the size limit is left out (dataset PARTIAL); a snapshot over the chunk limit is not stored;
 *   2. coverage is honest per dataset: COMPLETE only when the source says so and nothing was dropped; a failed or forbidden read is NOT_PERMITTED / UNKNOWN; anything partial, truncated or quarantined is PARTIAL.
 *      A restore needs COMPLETE coverage of every dataset it uses, so partial or unknown data can never be restored from;
 *   3. PERSON DATA: an object whose descriptor holds a direct person identifier or a person-named key is QUARANTINED (excluded, never stored) and its dataset is marked PARTIAL; the run reports how many. Group MEMBERSHIP is not a
 *      collectable dataset at all (it is not in the allowed dataset list), so no membership and no person descriptor is ever read or stored here;
 *   4. the snapshot time is the OLDEST collection time among the datasets read, so the 24 h restore age limit is measured against the least fresh data, never the time the header was sealed;
 *   5. signing uses an injected signer (a synthetic seed in tests; no production key is configured anywhere in this repository). Without a signer the snapshot is stored UNSIGNED and is comparison-only (it can never be restored).
 * SOURCES. `savedExtendedDatasetsSource` (infra) adapts the results `ft_collectExtendedDatasets_v1` already stored (workflows, schemes, screens, ...): comparison material for the extended inventory. The three RESTORE datasets
 * (fields, permissionSchemes, projectRoleActors) are read by `createJiraSnapshotSource` (infra/enterprise/snapshotJiraSource.ts), proven with a FAKE transport only: no restorable snapshot has been produced from a real Jira site.
 */
import { containsDirectIdentifier } from '../actorRef';
import { scopeDigestOf } from '../auditEvent';
import { byteLength, isJsonSafe, parseUtcIso } from '../canonical';
import { KVS_VALUE_BUDGET_BYTES } from '../valueBudget';
import { EXTENDED_DATASET_IDS, type CoverageState, type ExtendedResult } from '../inventory/extendedDatasets';
import type { SigningEnvironment } from '../signingEnvironment';
import { RESTORE_DATASET_OF } from './configRestore';
import { buildPayloadChunks, descriptorFits, type PayloadManifest } from './snapshotPayloadChunks';
import {
  SNAPSHOT_MAX_OBJECTS_PER_DATASET, descriptorDigestOf, refKeyDigestOf, sealSnapshot, snapshotPersonDataIn,
  type SnapshotDataset, type SnapshotObject, type SnapshotRecord,
} from './snapshotProvenance';
import type { PortOutcome } from './writePort';

export const SNAPSHOT_COLLECTOR_FLAG = 'ENTERPRISE_SNAPSHOT_COLLECTOR' as const;
export const snapshotCollectorEnabled = (env: Readonly<Record<string, string | undefined>>): boolean => env[SNAPSHOT_COLLECTOR_FLAG] === 'true';
/** Datasets the collector may read: the three restore datasets plus the extended inventory datasets that carry no person data by construction (group member counts and the audit-log summary excluded: counts of people are not configuration). */
export const COLLECTABLE_DATASETS: readonly string[] = Object.freeze([...new Set(Object.values(RESTORE_DATASET_OF)), ...EXTENDED_DATASET_IDS.filter((d) => d !== 'groupMemberCounts' && d !== 'auditLogSummary' && d !== 'licence')]);

export interface SourceObject { readonly ref: string; readonly descriptor: unknown; readonly dependsOn?: readonly string[] }
export interface SourceDataset { readonly objects: readonly SourceObject[]; /** true only when the source read everything it was asked to read */ readonly complete: boolean; /** when the source read was done (UTC ISO); the snapshot is dated by the OLDEST of these */ readonly collectedAtUtc: string;
  /** Person-level entries (individual role actors, user permission holders) the SOURCE left out by design and never passed on: a count only, no identifier. Group-level descriptors are still complete; the collector reports the count and does not store or restore person-level entries. */
  readonly personExcluded?: number }
/** Read-only source port. `OK` carries the dataset; FORBIDDEN maps to NOT_PERMITTED; anything else (and a throw) to UNKNOWN. */
export interface SnapshotSourcePort { readDataset(datasetId: string): Promise<PortOutcome<SourceDataset>> }
export type SinkResult = 'CREATED' | 'EXISTS' | 'ERROR';
/** Create-only sink: never overwrites. Chunks first, then the manifest, the header last. */
export interface SnapshotSinkPort {
  putChunk(scope: string, snapshotId: string, index: number, text: string): Promise<SinkResult>;
  putManifest(scope: string, snapshotId: string, manifest: PayloadManifest): Promise<SinkResult>;
  putHeader(scope: string, snapshotId: string, record: SnapshotRecord): Promise<SinkResult>;
}
export interface CollectInput {
  readonly enabled: boolean; readonly isAdministrator: boolean; readonly tenantId: string; readonly environment: SigningEnvironment; readonly runId: string; readonly snapshotId: string; readonly datasets: readonly string[];
  readonly source: SnapshotSourcePort; readonly sink: SnapshotSinkPort; readonly signer?: { readonly seedHex: string; readonly generation: number };
  /** Optional WRITE BUDGET on an injected clock (the Forge UI invocation limit is 25 s): before every write the collector checks that the writes still to do (chunks left, manifest, header, listing entry) fit at the pace observed so far, and otherwise stops
   *  BEFORE writing it with SNAPSHOT_COLLECTION_DEADLINE. No header has been written, so nothing is visible; the caller rolls the unpublished chunks back. A timeout is never the way a collection ends. */
  readonly writeBudget?: { readonly nowMs: () => number; readonly deadlineMs: number };
}
export type CollectResult =
  | { readonly ok: true; readonly snapshotId: string; readonly digest: string; readonly collectedAtUtc: string; readonly provenance: 'SIGNED' | 'UNSIGNED_COMPARISON_ONLY'; readonly coverage: Readonly<Record<string, CoverageState>>; readonly objectsStored: number; readonly quarantinedForPersonData: number; readonly restorable: boolean; readonly personEntriesExcluded: number; readonly payload: { readonly chunkCount: number; readonly totalBytes: number; readonly manifestDigest: string } }
  | { readonly ok: false; readonly code: string; readonly detail?: string };
const fail = (code: string, detail?: string): CollectResult => (detail === undefined ? { ok: false, code } : { ok: false, code, detail });
const REF = /^[A-Za-z0-9:_.\-/]{1,120}$/;

/** The ONE rule for what a source object may become: STORE (valid ref, JSON-safe descriptor within the size limit, no person data), PERSON (quarantined: never stored, never compared) or INVALID. Shared by collection and by the restore preview, so both see the same objects. */
export function sourceObjectDisposition(o: SourceObject): 'STORE' | 'PERSON' | 'INVALID' {
  if (typeof o?.ref !== 'string' || !REF.test(o.ref) || !isJsonSafe(o.descriptor) || o.descriptor === undefined || !descriptorFits(o.ref, o.descriptor)) return 'INVALID';
  return snapshotPersonDataIn({ ref: o.ref, descriptor: o.descriptor }) || containsDirectIdentifier(o.ref) ? 'PERSON' : 'STORE';
}

export async function collectSnapshot(i: CollectInput): Promise<CollectResult> {
  if (i.enabled !== true) return fail('SNAPSHOT_COLLECTOR_DISABLED');
  if (i.isAdministrator !== true) return fail('ADMINISTRATOR_REQUIRED');
  if (!Array.isArray(i.datasets) || i.datasets.length === 0 || new Set(i.datasets).size !== i.datasets.length || i.datasets.some((d) => !COLLECTABLE_DATASETS.includes(d))) return fail('DATASET_NOT_COLLECTABLE');
  const scope = scopeDigestOf(i.tenantId); const datasets: SnapshotDataset[] = []; const payloads: { ref: string; descriptor: unknown }[] = []; let quarantined = 0; let excluded = 0; let oldest: number | null = null;
  for (const id of i.datasets) {
    let out: PortOutcome<SourceDataset>;
    try { out = await i.source.readDataset(id); } catch { datasets.push({ datasetId: id, coverage: 'UNKNOWN', objectCount: 0, objects: [] }); continue; }
    if (out.status === 'FORBIDDEN') { datasets.push({ datasetId: id, coverage: 'NOT_PERMITTED', objectCount: 0, objects: [] }); continue; }
    if (out.status !== 'OK') { datasets.push({ datasetId: id, coverage: 'UNKNOWN', objectCount: 0, objects: [] }); continue; }
    const at = parseUtcIso(out.value.collectedAtUtc); if (at === null) return fail('SOURCE_TIME_INVALID', id);
    oldest = oldest === null ? at : Math.min(oldest, at);
    if (Number.isSafeInteger(out.value.personExcluded) && (out.value.personExcluded as number) > 0) excluded += out.value.personExcluded as number;
    let partial = out.value.complete !== true; const objects: SnapshotObject[] = []; const seen = new Set<string>();
    for (const o of [...out.value.objects].sort((a, b) => (a.ref < b.ref ? -1 : 1))) {
      const disp = sourceObjectDisposition(o);
      if (disp === 'INVALID' || seen.has(o.ref)) { partial = true; continue; }
      if (disp === 'PERSON') { quarantined += 1; partial = true; continue; }   // never stored, never half-stored
      if (objects.length >= SNAPSHOT_MAX_OBJECTS_PER_DATASET) { partial = true; continue; }
      seen.add(o.ref); objects.push({ ref: o.ref, descriptorDigest: descriptorDigestOf(scope, o.ref, o.descriptor), dependsOn: [...(o.dependsOn ?? [])] }); payloads.push({ ref: o.ref, descriptor: o.descriptor });
    }
    datasets.push({ datasetId: id, coverage: partial ? 'PARTIAL' : 'COMPLETE', objectCount: objects.length, objects });
  }
  if (oldest === null) return fail('NO_DATASET_READABLE');   // nothing readable: no snapshot is better than an empty one
  const collectedAtUtc = new Date(oldest).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const built = buildPayloadChunks(scope, i.snapshotId, payloads); if ('code' in built) return fail(built.code, built.detail);
  const sealed = sealSnapshot({ tenantId: i.tenantId, environment: i.environment, snapshotId: i.snapshotId, collectedAtUtc, runId: i.runId, datasets, payloadManifest: built.built.ref }, i.signer);
  if ('code' in sealed) return fail(sealed.code);
  if (byteLength(JSON.stringify(sealed.record)) > KVS_VALUE_BUDGET_BYTES) return fail('SNAPSHOT_HEADER_TOO_LARGE', `HEADER_BYTES_${byteLength(JSON.stringify(sealed.record))}`);   // the signed header is ONE value listing every object: refused BEFORE any chunk is written (never found out at the header write, after the payload)
  const wb = i.writeBudget; const writeStart = wb?.nowMs() ?? 0; const nChunks = built.built.chunks.length;
  const outOfTime = (done: number, left: number): boolean => { if (!wb) return false; const now = wb.nowMs(); return now >= wb.deadlineMs || now + (done > 0 ? ((now - writeStart) / done) * left : 0) > wb.deadlineMs; };
  for (const c of built.built.chunks) {   // chunks FIRST, then the manifest, the header last
    if (outOfTime(c.ref.index, nChunks - c.ref.index + 3)) return fail('SNAPSHOT_COLLECTION_DEADLINE', `CHUNK_${c.ref.index}_OF_${nChunks}`);
    let r: SinkResult; try { r = await i.sink.putChunk(scope, i.snapshotId, c.ref.index, c.text); } catch { r = 'ERROR'; }
    if (r === 'EXISTS') return fail('SNAPSHOT_ID_IN_USE', `CHUNK_${c.ref.index}`); if (r !== 'CREATED') return fail('SNAPSHOT_STORE_UNAVAILABLE', 'PAYLOAD');
  }
  if (outOfTime(nChunks, 3)) return fail('SNAPSHOT_COLLECTION_DEADLINE', 'MANIFEST');
  let m: SinkResult; try { m = await i.sink.putManifest(scope, i.snapshotId, built.built.manifest); } catch { m = 'ERROR'; }
  if (m === 'EXISTS') return fail('SNAPSHOT_ID_IN_USE', 'MANIFEST'); if (m !== 'CREATED') return fail('SNAPSHOT_STORE_UNAVAILABLE', 'MANIFEST');
  if (outOfTime(nChunks + 1, 2)) return fail('SNAPSHOT_COLLECTION_DEADLINE', 'HEADER');
  let h: SinkResult; try { h = await i.sink.putHeader(scope, i.snapshotId, sealed.record); } catch { h = 'ERROR'; }   // the header LAST
  if (h === 'EXISTS') return fail('SNAPSHOT_ID_IN_USE', 'HEADER'); if (h !== 'CREATED') return fail('SNAPSHOT_STORE_UNAVAILABLE', 'HEADER');
  const coverage = Object.freeze(Object.fromEntries(datasets.map((d) => [d.datasetId, d.coverage])));
  return { ok: true, snapshotId: i.snapshotId, digest: sealed.record.digest, collectedAtUtc, provenance: i.signer ? 'SIGNED' : 'UNSIGNED_COMPARISON_ONLY', coverage, objectsStored: payloads.length, quarantinedForPersonData: quarantined, personEntriesExcluded: excluded, payload: { chunkCount: built.built.ref.chunkCount, totalBytes: built.built.ref.totalBytes, manifestDigest: built.built.ref.digest }, restorable: i.signer !== undefined && datasets.some((d) => d.coverage === 'COMPLETE') };
}

/** Adapts the saved result of `ft_collectExtendedDatasets_v1` (an ExtendedResult plus its collection time) to a source dataset. Entries are `{ i, n, a, b, c }`: ids, names and counts only. */
export function sourceDatasetOfExtended(result: ExtendedResult, collectedAtUtc: string): PortOutcome<SourceDataset> {
  if (result.state === 'NOT_PERMITTED') return { status: 'FORBIDDEN' };
  if (result.state === 'UNKNOWN' || result.state === 'DISABLED') return { status: 'ERROR', transient: false };
  return { status: 'OK', value: { complete: result.state === 'COMPLETE' && result.unreadable === 0, collectedAtUtc, objects: result.items.map((e) => ({ ref: `EXT:${result.id}:${refKeyDigestOf(e.i)}`, descriptor: e })) } };
}
