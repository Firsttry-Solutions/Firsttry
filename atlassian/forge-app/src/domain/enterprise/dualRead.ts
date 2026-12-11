/**
 * Dual-read adapter: ONE read path that returns either a LEGACY_SINGLE_VALUE snapshot (written before sharding) or a sharded COMMITTED run, as the same
 * DatasetDescriptor DTO. Read-only: this module contains no storage write, legacy values and their recorded hashes are copied verbatim and never recomputed or
 * replaced, and no migration or conversion of legacy data exists anywhere in the module family.
 */
import { COVERAGE_DATASETS, LEGACY_STATEMENT, hasCoverage, isCoverageState, type CoverageState } from '../../resolvers/coverage';
import { HEX64 } from './canonical';
import { describeLegacySingleValue, type DatasetKind } from './shardedEvidence';
import { validateRunManifest } from './runManifest';
import { runManifestKey } from './runManifest';
import { readPublicationState } from './publication';
import { readManifests } from './jobRecord';
import { listAllKeys, type KvStore } from './kvPort';
import { LEGACY_CHAIN_PREFIX } from './runKeys';

export interface DatasetDescriptor {
  layout: 'LEGACY_SINGLE_VALUE' | 'SHARDED_COMMITTED';
  runId: string;
  datasetKind: DatasetKind;
  /** null for a legacy snapshot (its datasets are not separately stored). */
  datasetId: string | null;
  coverageState: CoverageState;
  legacy: boolean;
  /** Sharded: the dataset hash over the ordered chunk hashes. Legacy: digest of the value as read now (NOT the recorded hash). */
  contentHash: string | null;
  /** Legacy only: copied verbatim from the pointer record / chain entry; never recomputed. */
  recordedCanonicalHash: string | null;
  recordedChainSnapshotHash: string | null;
}
export interface RunDescriptor {
  runId: string;
  layout: 'LEGACY_SINGLE_VALUE' | 'SHARDED_COMMITTED';
  /** true only for a readable legacy snapshot, or a COMMITTED sharded run whose marker, run manifest, dataset manifests and chunks all verify. */
  presentable: boolean;
  legacy: boolean;
  phase: string;
  datasets: DatasetDescriptor[];
}

const LEGACY_KEY = /^ft:snapshot:governance:\d+$/;
const RUN_ID = /^[A-Za-z0-9._-]{8,64}$/;
const hexOrNull = (v: unknown): string | null => (typeof v === 'string' && HEX64.test(v) ? v : null);

async function describeLegacy(snapshotKey: string, kv: KvStore): Promise<RunDescriptor> {
  const none = (phase: string): RunDescriptor => ({ runId: snapshotKey, layout: 'LEGACY_SINGLE_VALUE', presentable: false, legacy: true, phase, datasets: [] });
  const value = (await kv.get(snapshotKey)) as { snapshotKind?: unknown; collection?: unknown } | undefined;
  if (value === undefined) return none('NO_JOB');
  if (!value || typeof value !== 'object' || value.snapshotKind !== 'GOVERNANCE') return none('UNKNOWN_LEGACY');
  let canonical: string | null = null;
  for (const pointer of ['ft:snapshot:last:v1', 'ft:snapshot:latest:governance']) {
    const p = (await kv.get(pointer)) as { snapshotId?: unknown; canonicalHash?: unknown } | undefined;
    if (p && p.snapshotId === snapshotKey && canonical === null) canonical = hexOrNull(p.canonicalHash);
  }
  let chainHash: string | null = null;
  for (const k of await listAllKeys(kv, LEGACY_CHAIN_PREFIX)) {
    const e = (await kv.get(k)) as { snapshotKey?: unknown; snapshotHash?: unknown } | undefined;
    if (e && e.snapshotKey === snapshotKey && chainHash === null) chainHash = hexOrNull(e.snapshotHash);
  }
  const d = describeLegacySingleValue({ snapshotKey, value, recordedCanonicalHash: canonical, recordedChainSnapshotHash: chainHash });
  const cov = hasCoverage(value.collection) ? ((value.collection as { coverage: Record<string, { state?: unknown }> }).coverage) : null;
  const datasets: DatasetDescriptor[] = COVERAGE_DATASETS.map(k => ({
    layout: 'LEGACY_SINGLE_VALUE' as const, runId: snapshotKey, datasetKind: k, datasetId: null,
    coverageState: cov && isCoverageState(cov[k]?.state) ? (cov[k].state as CoverageState) : 'UNKNOWN', legacy: true,
    contentHash: d.valueDigest, recordedCanonicalHash: d.recordedCanonicalHash, recordedChainSnapshotHash: d.recordedChainSnapshotHash,
  }));
  return { runId: snapshotKey, layout: 'LEGACY_SINGLE_VALUE', presentable: true, legacy: true, phase: 'LEGACY', datasets };
}

async function describeSharded(runId: string, kv: KvStore): Promise<RunDescriptor> {
  const st = await readPublicationState(runId, kv);
  const base = { runId, layout: 'SHARDED_COMMITTED' as const, legacy: false, phase: st.phase };
  if (!st.presentable || !st.record) return { ...base, presentable: false, datasets: [] };
  const run = validateRunManifest(await kv.get(runManifestKey(runId)));
  const { manifests } = await readManifests(kv, st.record);
  if (!run.ok) return { ...base, presentable: false, datasets: [] };
  const datasets: DatasetDescriptor[] = manifests.map(m => ({
    layout: 'SHARDED_COMMITTED' as const, runId, datasetKind: m.dataset.datasetKind, datasetId: m.dataset.datasetId, coverageState: m.coverage.state, legacy: false,
    contentHash: m.datasetHash, recordedCanonicalHash: null, recordedChainSnapshotHash: null,
  }));
  return { ...base, presentable: true, datasets };
}

/** The single read path. `idOrKey` is a legacy snapshot key (ft:snapshot:governance:<ms>) or a publication run id. */
export async function describeRun(idOrKey: string, kv: KvStore): Promise<RunDescriptor> {
  if (typeof idOrKey === 'string' && LEGACY_KEY.test(idOrKey)) return describeLegacy(idOrKey, kv);
  if (typeof idOrKey === 'string' && RUN_ID.test(idOrKey)) return describeSharded(idOrKey, kv);
  throw new Error('RUN_ID_INVALID');
}
export { LEGACY_STATEMENT };
