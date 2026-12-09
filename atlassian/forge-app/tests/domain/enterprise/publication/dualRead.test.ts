/**
 * Lane 1 / migration compatibility: one read path returns either a LEGACY_SINGLE_VALUE dataset or a sharded COMMITTED dataset as the SAME DatasetDescriptor DTO.
 * Proven against the real fixture (4628a279 legacy KV state): originals byte-identical, recorded hashes untouched, and no destructive migration exists.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { describeRun, type DatasetDescriptor } from '../../../../src/domain/enterprise/dualRead';
import { publishDatasets } from '../../../../src/domain/enterprise/publication';
import { canonicalJson } from '../../../../src/domain/enterprise/canonical';
import { COVERAGE_DATASETS } from '../../../../src/resolvers/coverage';
import { mkWorld, kvOf, mkInput, mkDeps, FenceDouble, invoke } from '../../../__mocks__/publication-harness';

const FX = JSON.parse(readFileSync(join(__dirname, '../../../fixtures/legacy_compat/legacy_kv_state_4628a279.json'), 'utf8'));
const LEGACY = 'ft:snapshot:governance:1796494736356';
const seed = (w: any) => { for (const [k, v] of Object.entries(FX)) w.kvs.rawSet(k, v); };
const snapshotOf = (w: any) => Object.fromEntries(w.kvs.rawKeys('ft:').map((k: string) => [k, canonicalJson(w.kvs.rawGet(k))]));

describe('legacy single-value dataset', () => {
  it('is returned as LEGACY_SINGLE_VALUE descriptors (one per coverage dataset, all UNKNOWN: completeness asserted, not verified) with the recorded hashes untouched', async () => {
    const w = mkWorld(); seed(w); const kv = kvOf(w);
    const r = (await invoke(w, () => describeRun(LEGACY, kv))).value;
    expect(r).toMatchObject({ runId: LEGACY, layout: 'LEGACY_SINGLE_VALUE', presentable: true, legacy: true });
    expect(r.datasets.map((d: DatasetDescriptor) => d.datasetKind).sort()).toEqual([...COVERAGE_DATASETS].sort());
    for (const d of r.datasets as DatasetDescriptor[]) {
      expect(d).toMatchObject({ layout: 'LEGACY_SINGLE_VALUE', legacy: true, coverageState: 'UNKNOWN', datasetId: null });
      expect(d.recordedCanonicalHash).toBe(FX['ft:snapshot:last:v1'].canonicalHash);
      expect(d.recordedChainSnapshotHash).toBe(FX['ft:chain:v2:e:0000000000'].snapshotHash);
      expect(d.recordedCanonicalHash).toBe('4f38f5f3002d544dba544bb78ae49ed5856c0f4af55c053ff6204c2cd20cdd6b');
    }
  });
  it('the read changes nothing: every fixture key is byte-identical afterwards and not a single write was issued', async () => {
    const w = mkWorld(); seed(w); const kv = kvOf(w);
    const before = snapshotOf(w);
    await invoke(w, () => describeRun(LEGACY, kv));
    expect(snapshotOf(w)).toEqual(before);
    for (const [k, v] of Object.entries(FX)) expect(canonicalJson(w.kvs.rawGet(k))).toBe(canonicalJson(v));
    expect(w.meter.writeOps()).toHaveLength(0);
  });
  it('a legacy key that is absent, malformed, or not a snapshot is not presentable (never fabricated)', async () => {
    const w = mkWorld(); const kv = kvOf(w);
    expect((await invoke(w, () => describeRun(LEGACY, kv))).value).toMatchObject({ presentable: false, datasets: [], phase: 'NO_JOB' });
    w.kvs.rawSet('ft:snapshot:governance:5', { junk: true });
    expect((await invoke(w, () => describeRun('ft:snapshot:governance:5', kv))).value).toMatchObject({ presentable: false, datasets: [] });
  });
  it('a legacy-shaped snapshot that DOES carry computed coverage reports its real per-dataset states', async () => {
    const w = mkWorld(); const kv = kvOf(w);
    const v = { ...FX[LEGACY], collection: { ...(FX[LEGACY].collection ?? {}), coverage: { version: 1, basis: 'FIRSTTRY_COVERAGE_V1', overall: 'PARTIAL', accounts: { state: 'COMPLETE' }, projects: { state: 'PARTIAL' }, projectSchemeMapping: { state: 'COMPLETE' }, projectRoles: { state: 'COMPLETE' }, permissionSchemes: { state: 'COMPLETE' } } } };
    w.kvs.rawSet('ft:snapshot:governance:1796494736999', v);
    const r = (await invoke(w, () => describeRun('ft:snapshot:governance:1796494736999', kv))).value;
    expect(r.datasets.find((d: any) => d.datasetKind === 'projects').coverageState).toBe('PARTIAL');
    expect(r.datasets.every((d: any) => d.layout === 'LEGACY_SINGLE_VALUE')).toBe(true);
  });
});

describe('sharded COMMITTED dataset through the same DTO', () => {
  it('has exactly the same descriptor fields as the legacy one; only a COMMITTED, consistent run is presentable', async () => {
    const w = mkWorld(); seed(w); const kv = kvOf(w); const fence = new FenceDouble();
    await invoke(w, () => publishDatasets(mkInput('job_dual0001'), mkDeps(w, fence.acquire())));
    const sharded = (await invoke(w, () => describeRun('job_dual0001', kv))).value;
    const legacy = (await invoke(w, () => describeRun(LEGACY, kv))).value;
    expect(sharded).toMatchObject({ layout: 'SHARDED_COMMITTED', presentable: true, legacy: false, phase: 'COMMITTED' });
    expect(Object.keys(sharded.datasets[0]).sort()).toEqual(Object.keys(legacy.datasets[0]).sort());
    expect(Object.keys(sharded).sort()).toEqual(Object.keys(legacy).sort());
    const accounts = sharded.datasets.find((d: any) => d.datasetKind === 'accounts');
    expect(accounts).toMatchObject({ layout: 'SHARDED_COMMITTED', legacy: false, coverageState: 'COMPLETE', recordedCanonicalHash: null });
    expect(accounts.datasetId).toMatch(/^ds_/); expect(accounts.contentHash).toMatch(/^[0-9a-f]{64}$/);
  });
  it('a DRAFT (interrupted) run and a run with a lost chunk are never presentable as committed', async () => {
    const w = mkWorld(); const kv = kvOf(w); const fence = new FenceDouble();
    w.faults.killAfterWrite(10);
    await invoke(w, () => publishDatasets(mkInput('job_dual0001'), mkDeps(w, fence.acquire())));
    expect((await invoke(w, () => describeRun('job_dual0001', kv))).value).toMatchObject({ presentable: false, datasets: [], phase: 'DATA_COMPLETE' });
    const w2 = mkWorld(); const kv2 = kvOf(w2); const input = mkInput('job_dual0002');
    await invoke(w2, () => publishDatasets(input, mkDeps(w2, new FenceDouble().acquire())));
    w2.kvs.rawDelete(`ft:gov:v1:chunk:${input.datasets[0].manifest.dataset.datasetId}:0000000000`);
    const r = (await invoke(w2, () => describeRun('job_dual0002', kv2))).value;
    expect(r.presentable).toBe(false);
  });
  it('a sharded read never touches legacy data and vice versa: legacy keys stay byte-identical while a sharded run is published beside them', async () => {
    const w = mkWorld(); seed(w);
    const before = Object.fromEntries(Object.keys(FX).map(k => [k, canonicalJson(w.kvs.rawGet(k))]));
    await invoke(w, () => publishDatasets(mkInput('job_dual0001'), mkDeps(w, new FenceDouble().acquire())));
    // the test chain port really appends to the real chain, so the chain HEAD legitimately advances; everything else legacy is untouched
    for (const k of Object.keys(FX).filter(x => x !== 'ft:chain:v2:head')) expect(canonicalJson(w.kvs.rawGet(k)), k).toBe(before[k]);
    expect(w.kvs.rawGet('ft:chain:v2:e:0000000000')).toEqual(FX['ft:chain:v2:e:0000000000']);
  });
});

describe('no destructive migration function exists', () => {
  it('no exported symbol in the enterprise domain modules is named like a migration, conversion or legacy rewrite', () => {
    const dir = join(__dirname, '../../../../src/domain/enterprise');
    const files = readdirSync(dir).filter(f => f.endsWith('.ts'));
    for (const f of files) {
      const src = readFileSync(join(dir, f), 'utf8');
      for (const m of src.matchAll(/export (?:async )?(?:function|const|class) (\w+)/g)) expect(m[1], `${f}: ${m[1]}`).not.toMatch(/migrat|convertLegacy|upgradeLegacy|rewriteLegacy|toSharded|reshard|backfill/i);
    }
  });
  it('the dual-read module contains no storage write call at all', () => {
    const src = readFileSync(join(__dirname, '../../../../src/domain/enterprise/dualRead.ts'), 'utf8');
    expect(src).not.toMatch(/\.set\(|\.delete\(|kv\.set|kv\.delete|transact/);
  });
});
