/**
 * Test support (runtime builder E1): seeds the harness FakeKvs with the storage layouts the reporting readers read. `.mts` on purpose (never collected).
 *  - legacy single-value snapshots + the history index, shaped like ft_runAccessIntelligence_v1 writes them;
 *  - committed sharded runs, published through the REAL publication service (publishDatasets) so the keys, TTLs and write order are the production ones;
 *  - collection job records and the flags record.
 */
import { createHash } from 'node:crypto';
import { createWorld, generateTenant, type World } from '../scale/index.mts';
import { forgeKvsAdapter, type KvStore } from '../../../src/domain/enterprise/kvPort';
import { WhereConditions } from '../scale/fakeKvs.mts';
import { publishDatasets } from '../../../src/domain/enterprise/publication';
import { buildChunks, buildManifest, deriveDatasetId, startJob, type DatasetKind } from '../../../src/domain/enterprise/shardedEvidence';
import { COVERAGE_DATASETS, type CoverageState } from '../../../src/resolvers/coverage';
import { jobEntityKey, controlRecordKey } from '../../../src/domain/enterprise/storageKeys';
import type { JobRecord } from '../../../src/domain/enterprise/collection/jobModel';
import { FenceDouble, kvChainPort } from '../../__mocks__/publication-harness';
import { NO_ACTOR } from '../../../src/domain/enterprise/actorRef';
import { coverageObject, syntheticSnapshot, type CoverageOverrides } from '../reporting/fixtures.mts';
import { newJob } from '../../domain/enterprise/lane2/support/fixtures.mts';

export const NOW_MS = Date.parse('2026-12-06T12:00:00.000Z');
export const clockAt = (ms: number) => ({ nowMs: () => ms });
export const sha = (s: string) => createHash('sha256').update(s).digest('hex');
export const TENANT = generateTenant('small', { seed: 'runtime-e' });

export const mkWorldE = (): World => createWorld({ tenant: TENANT, autoDrive: true });
export const kvOfWorld = (w: World): KvStore => forgeKvsAdapter(w.kvs.kvs, WhereConditions.beginsWith);

export interface LegacySeed { ms: number; coverage?: CoverageOverrides; withoutCoverage?: boolean; omitPayload?: boolean; omitProjectIds?: boolean; canonicalHash?: string | null; findingKeysTruncated?: boolean }
export const legacyKey = (ms: number) => `ft:snapshot:governance:${ms}`;

/** Writes one legacy snapshot value and returns its history-index entry (the caller assembles the index, newest first). */
export function seedLegacy(w: World, s: LegacySeed): Record<string, unknown> {
  const key = legacyKey(s.ms);
  const createdAtUtc = new Date(s.ms).toISOString();
  const snap: any = { ...syntheticSnapshot(TENANT, coverageObject(s.coverage ?? {})), snapshotId: key, snapshotKind: 'GOVERNANCE', createdAtUtc };
  if (s.withoutCoverage) snap.collection = { ...snap.collection, coverage: undefined };
  if (s.omitProjectIds) snap.projectInventory = snap.projectInventory.map((p: any) => ({ ...p, id: undefined }));
  if (!s.omitPayload) w.kvs.rawSet(key, snap);
  const findingKeys: string[] = snap.accessGrants.findings.filter((f: any) => f.severity !== 'INFO').flatMap((f: any) => f.appliesTo.map((k: string) => `${f.id}:${k}`));
  const findingProjectIds: Record<string, string> = {};
  for (const p of snap.projectInventory) if (p.id) findingProjectIds[p.key] = String(p.id);
  return { snapshotId: key, createdAtUtc, canonicalHash: s.canonicalHash === undefined ? sha(`canon:${s.ms}`) : s.canonicalHash, totalUsers: 10, activeUsers: 9, findingKeys, findingKeysTruncated: s.findingKeysTruncated === true, findingProjectIds, coverage: 'COMPLETE' };
}
export const seedIndex = (w: World, entries: unknown) => w.kvs.rawSet('ft:snapshot:index:v1', { schemaVersion: 1, entries });

export interface ShardedSeed { jobId: string; snapshotId?: string; createdAtUtc?: string; kinds?: DatasetKind[]; items?: number; pad?: number; withProjectIds?: boolean; coverage?: Partial<Record<DatasetKind, CoverageState>>; context?: 'ADMIN_INITIATED' | 'SCHEDULED_APP' }
export function shardedInput(s: ShardedSeed) {
  const kinds = s.kinds ?? ['accounts', 'projects'];
  const snapshotId = s.snapshotId ?? '1796494736356';
  const createdAtUtc = s.createdAtUtc ?? '2026-12-05T10:00:00.000Z';
  const datasets = kinds.map((k) => {
    const identity = { datasetId: deriveDatasetId(snapshotId, k), datasetKind: k, schemaVersion: 'ecl.dataset@1' } as any;
    const n = s.items ?? 40;
    const items = Array.from({ length: n }, (_, i) => (k === 'projects' && s.withProjectIds ? { projectId: String(10000 + i), key: `P${i}`, pad: 'y'.repeat(s.pad ?? 3000) } : { id: String(i), pad: 'y'.repeat(s.pad ?? 3000) }));
    const b = buildChunks(identity, items);
    if (!b.ok) throw new Error(b.errors.join());
    const state = s.coverage?.[k] ?? 'COMPLETE';
    const m = buildManifest({ dataset: identity, collectionContext: s.context ?? 'ADMIN_INITIATED', coverage: { state, reason: state === 'COMPLETE' ? null : `${k.toUpperCase()}_${state}`, basis: 'B' }, jobId: s.jobId, createdAtUtc, chunkRefs: b.chunks.map(c => c.ref) });
    if (!m.ok) throw new Error(m.errors.join());
    return { chunks: b.chunks, manifest: m.value };
  });
  const j = startJob({ jobId: s.jobId, createdAtUtc, expectedDatasets: kinds });
  if (!j.ok) throw new Error(j.errors.join());
  return { snapshotId, job: j.value, datasets };
}

/** Publishes a sharded run through the real publication service and asserts it committed. */
export async function publishRun(w: World, s: ShardedSeed) {
  const kv = kvOfWorld(w); const input = shardedInput(s); const fence = new FenceDouble();
  const r = await w.runAsync(() => publishDatasets(input, { kv, fence: fence.acquire(), chain: kvChainPort(kv), clock: { nowMs: () => NOW_MS }, actor: NO_ACTOR }));
  if (r.status !== 'COMPLETED' || (r.value as { status: string }).status !== 'COMMITTED') throw new Error(`fixture publication failed: ${r.status} ${JSON.stringify(r.value)}`);
  return input;
}
export const chunkKeysOf = (w: World, input: ReturnType<typeof shardedInput>) => input.datasets.flatMap(d => d.chunks.map(c => `ft:gov:v1:chunk:${d.manifest.dataset.datasetId}:${String(c.ref.index).padStart(10, '0')}`));

// ---- collection ---------------------------------------------------------------------------------------------------------------------------------------

export function seedJob(w: World, o: { request: string; nowMs: number; state?: 'COMMITTED' | 'FAILED' | 'PARTIAL' | 'QUEUED'; reason?: string; updatedAtMs?: number }): JobRecord {
  const base = newJob({ trigger: { kind: 'MANUAL', clientRequestId: o.request }, nowMs: o.nowMs });
  const state = o.state ?? 'QUEUED';
  const rec: any = { ...base, state, updatedAtMs: o.updatedAtMs ?? o.nowMs + 1000, terminalReason: state === 'QUEUED' ? null : (o.reason ?? (state === 'COMMITTED' ? 'COMPLETE' : state === 'PARTIAL' ? 'PARTIAL_COMMITTED' : 'NON_RETRYABLE_ERROR')) };
  w.kvs.rawSet(jobEntityKey(rec.jobId), rec);
  return rec;
}
export const seedFlags = (w: World, scheduleEnabled: boolean) => w.kvs.rawSet(controlRecordKey('flags'), { schemaVersion: 1, version: 1, collectionEnabled: true, scheduleEnabled, maxPointsPerHour: null });
export { COVERAGE_DATASETS };
