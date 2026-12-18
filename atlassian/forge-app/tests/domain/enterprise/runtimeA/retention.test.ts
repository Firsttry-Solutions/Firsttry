/** Integration A: readRunRetentionState (five states, exact wording) and the retention sweep executor over the real adapters. */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../../../support/scale/index.mts')).forgeKvsMock(() => H.world));

import { mkRtWorld, realDeps, realKv } from '../../../support/runtimeA/rig.mts';
import { mkInput, FenceDouble } from '../../../__mocks__/publication-harness';
import { publishRun } from '../../../../src/services/enterprise/publicationService';
import { readRunRetentionState } from '../../../../src/services/enterprise/retentionState';
import { executeRetentionSweep } from '../../../../src/infra/enterprise/retentionSweep';
import { RETENTION_STATE_TEXT, RETENTION_STATES } from '../../../../src/domain/enterprise/retention';
import { chunkKey, manifestKey, jobKey } from '../../../../src/domain/enterprise/storageKeys';
import { runManifestKey } from '../../../../src/domain/enterprise/runManifest';
import { DELETE_JOB_KEY } from '../../../../src/infra/kvlock';

const RUN = 'job_ret00001'; const DAY = 86_400_000;
async function world() {
  const w = mkRtWorld(vi, 'rtA-ret', '2026-12-05T10:05:00.000Z'); H.world = w;
  const input = mkInput(RUN); const f = new FenceDouble();
  expect(((await w.runAsync(() => publishRun(input, realDeps(w, f.acquire())))).value as any).status).toBe('COMMITTED');
  return { w, input, f, kv: realKv(w).kv, clock: { nowMs: () => w.clock.now() } };
}
const chunkKeys = (input: any) => input.datasets.flatMap((d: any) => d.chunks.map((c: any) => chunkKey(d.manifest.dataset.datasetId, c.ref.index)));

describe('readRunRetentionState: the five states over real storage', () => {
  it('COMPLETE, then RAW_EXPIRED after 90 d (chunks physically present but expired are not served), then still RAW_EXPIRED after the platform sweeps them', async () => {
    const { w, kv, clock } = await world();
    const a: any = await readRunRetentionState(RUN, { kv, clock });
    expect(a).toMatchObject({ found: true, state: 'COMPLETE_EVIDENCE_AVAILABLE', text: RETENTION_STATE_TEXT.COMPLETE_EVIDENCE_AVAILABLE }); expect(a.claims.representsCurrentPermissions).toBe(false);
    await w.advance(91 * DAY);
    const b: any = await readRunRetentionState(RUN, { kv, clock });
    expect(b).toMatchObject({ state: 'RAW_EXPIRED_UNDER_POLICY', text: RETENTION_STATE_TEXT.RAW_EXPIRED_UNDER_POLICY }); expect(b.claims.reconstructable).toBe(false);
    w.kvs.sweepExpired();
    expect(((await readRunRetentionState(RUN, { kv, clock })) as any).state).toBe('RAW_EXPIRED_UNDER_POLICY');
  });
  it('INTEGRITY when a chunk is altered (never explained as expiry inside retention); UNEXPECTED_MISSING when a chunk vanishes inside retention', async () => {
    const { w, input, kv, clock } = await world();
    const k = chunkKeys(input)[0];
    w.kvs.rawDelete(k);
    expect(((await readRunRetentionState(RUN, { kv, clock })) as any)).toMatchObject({ state: 'UNEXPECTED_MISSING_EVIDENCE', text: RETENTION_STATE_TEXT.UNEXPECTED_MISSING_EVIDENCE });
    const k2 = chunkKeys(input)[1]; w.kvs.rawSet(k2, { records: ['tampered'] });
    expect(((await readRunRetentionState(RUN, { kv, clock })) as any).state).toBe('INTEGRITY_VERIFICATION_FAILED');
    await w.advance(60 * DAY);   // still inside the raw retention: the failure is never explained as expiry
    expect(((await readRunRetentionState(RUN, { kv, clock })) as any).state).toBe('INTEGRITY_VERIFICATION_FAILED');
  });
  it('after the manifests expire: HISTORICAL_METADATA_RETAINED when a retained record cites the run, otherwise RAW_EXPIRED; unknown run is not found', async () => {
    const { w, kv, clock } = await world();
    w.kvs.rawSet('ft:gov:v1:dec:dec_cite0001', { payload: { runId: RUN } });
    await w.advance(366 * DAY);
    const r: any = await readRunRetentionState(RUN, { kv, clock });
    expect(r.state).toBe('HISTORICAL_METADATA_RETAINED');
    w.kvs.rawDelete('ft:gov:v1:dec:dec_cite0001');
    expect(((await readRunRetentionState(RUN, { kv, clock })) as any).state).toBe('RAW_EXPIRED_UNDER_POLICY');
    expect(await readRunRetentionState('job_unknown01', { kv, clock })).toEqual({ found: false, runId: 'job_unknown01' });
    await expect(readRunRetentionState('bad id', { kv, clock })).rejects.toThrow('RUN_ID_INVALID');
  });
  it('all five states exist with non-empty wording that never promises reconstruction', () => {
    expect(RETENTION_STATES).toHaveLength(5);
    for (const s of RETENTION_STATES) expect(RETENTION_STATE_TEXT[s]).not.toMatch(/reconstruct|rebuilt|restore|recoverable|tamper-proof|certified/i);
  });
});

describe('retention sweep executor', () => {
  it('raw chunks of a run past 90 d are deleted; manifests and the committed marker stay; a second pass deletes nothing; fenced and bounded', async () => {
    const { w, input, f, kv, clock } = await world();
    await w.advance(100 * DAY);
    const n = chunkKeys(input).length;
    const partial: any = (await w.runAsync(() => executeRetentionSweep(kv, { fence: f.acquire(), clock }, {}, { maxKeys: 2 }))).value;
    expect(partial).toMatchObject({ status: 'OK', deleted: 2, complete: false });
    const full: any = (await w.runAsync(() => executeRetentionSweep(kv, { fence: f.acquire(), clock }))).value;
    expect(full).toMatchObject({ status: 'OK', deleted: n - 2, complete: true }); expect(full.audit).toHaveLength(1);
    for (const k of chunkKeys(input)) expect(w.kvs.rawHas(k)).toBe(false);
    for (const d of input.datasets) expect(w.kvs.rawHas(manifestKey(d.manifest.dataset.datasetId))).toBe(true);
    expect(w.kvs.rawHas(runManifestKey(RUN))).toBe(true); expect(w.kvs.rawHas(jobKey(RUN))).toBe(true);
    expect(((await w.runAsync(() => executeRetentionSweep(kv, { fence: f.acquire(), clock }))).value as any).deleted).toBe(0);
    expect(((await readRunRetentionState(RUN, { kv, clock })) as any).state).toBe('RAW_EXPIRED_UNDER_POLICY');
  });
  it('a configured shorter audit period removes the whole run, job record last; younger data is untouched', async () => {
    const { w, input, f, kv, clock } = await world();
    await w.advance(120 * DAY);
    const r: any = (await w.runAsync(() => executeRetentionSweep(kv, { fence: f.acquire(), clock }, { auditDays: 100 }))).value;
    expect(r.status).toBe('OK');
    const deletes = w.meter.writeOps().filter((o: any) => o.op === 'delete').map((o: any) => o.keys[0]);
    expect(deletes[deletes.length - 1]).toBe(jobKey(RUN));
    expect(w.kvs.rawKeys('ft:gov:v1:')).toEqual([]);
    void input;
  });
  it('keeps a record that a live committed run cites, never touches control records or legacy snapshots, refuses above-ceiling audit days, refuses while a deletion is open or the fence is stale', async () => {
    const { w, f, kv, clock } = await world();
    const old = new Date(w.clock.now() - 400 * DAY).toISOString();
    w.kvs.rawSet('ft:gov:v1:dec:dec_live0001', { createdAtUtc: old, payload: { runId: RUN } });
    w.kvs.rawSet('ft:gov:v1:dec:dec_gone0001', { createdAtUtc: old, payload: { note: 'x' } });
    w.kvs.rawSet('ft:snapshot:governance:1600000000000', { x: 1 });
    const r: any = (await w.runAsync(() => executeRetentionSweep(kv, { fence: f.acquire(), clock }))).value;
    expect(r.skipped).toContainEqual({ key: 'ft:gov:v1:dec:dec_live0001', reason: 'REFERENCED_BY_LIVE_RUN' });
    expect(w.kvs.rawHas('ft:gov:v1:dec:dec_live0001')).toBe(true); expect(w.kvs.rawHas('ft:gov:v1:dec:dec_gone0001')).toBe(false);
    expect(w.kvs.rawHas('ft:snapshot:governance:1600000000000')).toBe(true); expect(r.legacyLeftToLegacyPath).toBe(1);
    expect(((await w.runAsync(() => executeRetentionSweep(kv, { fence: f.acquire(), clock }, { auditDays: 400 }))).value as any)).toMatchObject({ status: 'REFUSED', code: 'AUDIT_DAYS_EXCEEDS_KVS_TTL' });
    const stale = f.acquire(); f.acquire();
    await w.advance(100 * DAY);
    expect(((await w.runAsync(() => executeRetentionSweep(kv, { fence: stale, clock }))).value as any)).toMatchObject({ status: 'REFUSED', code: 'STALE_FENCE' });
    w.kvs.rawSet(DELETE_JOB_KEY, { jobId: 'j' });
    expect(((await w.runAsync(() => executeRetentionSweep(kv, { fence: f.acquire(), clock }))).value as any)).toMatchObject({ status: 'REFUSED', code: 'DELETION_IN_PROGRESS' });
  });
  it('kill at every delete: the next pass completes the sweep with nothing left', async () => {
    const probe = await world(); await probe.w.advance(120 * DAY);
    const before = probe.w.meter.writeOps().length;
    await probe.w.runAsync(() => executeRetentionSweep(probe.kv, { fence: probe.f.acquire(), clock: probe.clock }, { auditDays: 100 }));
    const n = probe.w.meter.writeOps().length - before;
    expect(n).toBeGreaterThan(5);
    for (let k = 1; k <= n; k++) {
      const { w, f, kv, clock } = await world(); await w.advance(120 * DAY);
      w.faults.clear(); w.faults.killAfterWrite(w.meter.writeOps().length + k);
      expect((await w.runAsync(() => executeRetentionSweep(kv, { fence: f.acquire(), clock }, { auditDays: 100 }))).status, `k=${k}`).toBe('KILLED_FAULT');
      w.faults.clear();
      await w.runAsync(() => executeRetentionSweep(kv, { fence: f.acquire(), clock }, { auditDays: 100 }));
      expect(w.kvs.rawKeys('ft:gov:v1:'), `k=${k}`).toEqual([]);
    }
  }, 120_000);
});
