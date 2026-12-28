/**
 * Executor level: the FINAL CHECK of a run of 20 / 40 / 80 MB of sealed pieces, in storage units, with the platform's real limits (4,000 read units a minute, 10 KB units).
 * The pieces are written by the executor's own writer (so their sizes are recorded as in production), sealed by hand-built manifests, and the real `commitRun` is called repeatedly: each call that runs out of the minute's
 * units answers WAIT, the clock moves, the next call continues from the store. Also: a stop (worker lost) before every save, a changed piece, a ceiling refused before any read.
 */
import { describe, it, expect } from 'vitest';
import { createWorld } from '../../../support/scale/index.mts';
import { TINY } from './support/runtimeRig.mts';
import { kvOf, kvChainPort } from '../../../__mocks__/publication-harness';
import { readPublicationState } from '../../../../src/domain/enterprise/publication';
import { chunkKeyAddr } from '../../../../src/domain/enterprise/storageKeys';
import { CollectionExecutor, manifestUnitsUpperBound } from '../../../../src/infra/enterprise/collectionExecutor';
import { buildManifest, deriveDatasetId, packChunks } from '../../../../src/domain/enterprise/shardedEvidence';
import { manifestKey } from '../../../../src/domain/enterprise/storageKeys';
import { latestCommittedRun } from '../../../../src/infra/enterprise/pumpMaintenance';

import { createHash } from 'node:crypto';
const JOB = 'job_' + createHash('sha256').update('r7-final-check').digest('hex').slice(0, 32);

/** A synthetic run: `mb` megabytes of pieces in the datasets of the plan, written through the executor's writer. */
async function seedRun(mb: number, opts: { kinds?: string[] } = {}) {
  const world: any = createWorld({ tenant: TINY, startMs: Date.UTC(2027, 0, 5), autoDrive: true, jira: { burst: false } });
  const kv: any = kvOf(world); const t0 = world.clock.now(); const ref = { kv };
  const job: any = { schemaVersion: 1, jobId: JOB, contextKind: 'ADMIN_INITIATED', collectionKind: 'FULL', createdAtMs: t0, state: 'RUNNING', lease: { holderId: 'h1', generation: 1, expiresAtMs: Date.UTC(2099, 0, 1) }, checkpoint: { datasets: {} } };
  const clock = { nowMs: () => world.clock.now() };
  const mk = () => new (CollectionExecutor as any)({ kv: ref.kv, store: { getJob: async () => job }, clock, chain: kvChainPort(ref.kv), jira: {} } as never) as any;
  const writer = mk(); let written = 0;
  const kinds = opts.kinds ?? ['accounts', 'projects', 'projectRoles'];
  const perDataset = Math.floor((mb * 1024 * 1024) / kinds.length);
  for (const kind of kinds) {
    const datasetId = deriveDatasetId(JOB, kind as never); const refs: any[] = []; let entries = ''; let idx = 0; let bytes = 0;
    while (bytes < perDataset) {
      const items = [{ key: `P${idx}`, projectId: String(10_000 + idx), roles: [{ id: 1, name: 'r', actors: Array.from({ length: 280 }, (_, i) => ({ type: 'g', displayName: `${idx}-${i}-${'x'.repeat(430)}` })) }] }];
      const built = packChunks(datasetId, items, idx);
      if (!built.ok) throw new Error('pack ' + built.errors.join());
      for (const c of built.chunks) { written += Math.ceil(c.ref.byteLength / 10_240); if (written > 3_000) { await world.advance(61_000); written = 0; } entries += await writer.writePiece(datasetId, c.ref.index, c.text); refs.push(c.ref); bytes += c.ref.byteLength; idx = c.ref.index + 1; }
    }
    await writer.flushMeta(datasetId, 0, entries);
    const m = buildManifest({ dataset: { datasetId, datasetKind: kind as never, schemaVersion: 'ft.dataset@1' }, jobId: JOB, collectionContext: 'ADMIN_INITIATED', coverage: { state: 'COMPLETE', reason: null, basis: 'synthetic' }, createdAtUtc: new Date(t0).toISOString(), chunkRefs: refs } as never);
    if (!m.ok) throw new Error('manifest ' + (m as any).errors.join());
    await kv.set(manifestKey(datasetId), m.value, { failIfExists: true });
    job.checkpoint.datasets[kind] = { status: 'SEALED', sealedManifestHash: m.value.manifestHash, chunksWritten: refs.length, recordsCollected: refs.length };
  }
  await world.advance(61_000); world.meter.kvs.readUnits = 0; world.meter.kvs.peakReadUnitsPerMinute = 0;
  return { world, kv, ref, job, mk, kinds, t0 };
}

/** The runner's loop around commitRun: WAIT -> the clock moves to the resume time, then the same call again. A new executor per call = a worker restarted by the platform. */
async function driveCommit(s: any, o: { stopAfterCalls?: number; freshExecutor?: boolean } = {}) {
  let calls = 0, waits = 0, last: any = null; let ex = s.mk();
  for (let i = 0; i < 2_000; i++) {
    if (o.freshExecutor !== false) ex = s.mk();
    try { last = await ex.commitRun({ job: s.job, holder: { holderId: 'h1', generation: 1 } }); } catch (e: any) { if (!e?.workerLost) throw e; last = { kind: 'WAIT', resumeAfterMs: s.world.clock.now() + 1_000 }; }   // a lost worker: the platform runs the job again
    calls++;
    if (last.kind !== 'WAIT') break;
    waits++; await s.world.advance(Math.max(1_000, last.resumeAfterMs - s.world.clock.now() + 500));
    if (o.stopAfterCalls && calls >= o.stopAfterCalls) return { last: { kind: 'STOPPED' }, calls, waits };
  }
  return { last, calls, waits };
}
const lastWork = (kvs: any) => ({ refused: kvs.refusedReads, peak: kvs.peakReadUnitsPerMinute, units: kvs.readUnits });

describe('final check of 20 / 40 / 80 MB in storage units (executor level)', () => {
  for (const mb of [20, 40, 80]) it(`${mb} MB: published after waiting over minutes, no read refused, every piece read once, verified from the store`, async () => {
    const s = await seedRun(mb); const pieces = s.kinds.reduce((n: number, k: string) => n + s.job.checkpoint.datasets[k].chunksWritten, 0);
    const r = await driveCommit(s);
    const w = lastWork(s.world.meter.kvs);
    console.log('R7_FINALCHECK', JSON.stringify({ mb, pieces, ...r, ...w, minutes: Math.round((s.world.clock.now() - s.t0) / 60_000) }));
    expect(r.last.kind).toBe('COMMITTED'); expect(w.refused, 'no read refused by the platform').toBe(0); expect(w.peak).toBeLessThan(4000);
    // Item 6, changed assertion, reason recorded: the opening manifest reads now claim their real size bound instead of 24 units each; a 20 MB run (2,150 units measured) therefore fits the policy's 2,500 units of ONE minute and needs no wait. 40 and 80 MB still need more than one minute. The peak stays below the policy budget in every case.
    if (mb >= 40) expect(r.waits, 'a run this size needs more than one minute of units').toBeGreaterThan(0); else expect(w.units, 'the 20 MB run fits one minute').toBeLessThanOrEqual(2_500);
    expect(w.peak).toBeLessThanOrEqual(4_000);
    const latest = await latestCommittedRun(s.kv); expect(latest?.runId).toBe(JOB);
  }, 600_000);
});

/** A kv whose Nth write (1-based, counted from `arm`) throws instead of storing: the worker is lost before that save. */
function loseWorkerAt(s: any, n: number) {
  const real = s.kv; let count = 0; let armed = true;
  const wrapped = { ...real, set: async (...a: unknown[]) => { if (armed && ++count === n) { armed = false; throw Object.assign(new Error('WORKER_LOST'), { workerLost: true }); } return Reflect.apply(real.set, real, a); } };
  return { wrapped, writes: () => count };
}

describe('the final check survives a stop at each save, and a changed piece', () => {
  it('a worker lost before EACH of the writes of the final save: the next worker continues from the store and the run is published, verified, with no refused read', async () => {
    // how many writes does a clean final save make?
    const clean = await seedRun(20); let writes = 0; const realSet = clean.kv.set; clean.kv.set = async (...a: unknown[]) => { writes++; return Reflect.apply(realSet, clean.kv, a); };
    expect((await driveCommit(clean)).last.kind).toBe('COMMITTED'); expect(writes).toBeGreaterThan(5);
    const tried: number[] = [];
    for (let n = 1; n <= writes; n++) {
      const s = await seedRun(20); const lost = loseWorkerAt(s, n); const kv0 = s.kv; s.ref.kv = lost.wrapped;   // every worker from now on writes through the one that is lost at write n
      let first: any; try { first = await s.mk().commitRun({ job: s.job, holder: { holderId: 'h1', generation: 1 } }); } catch (e: any) { first = { kind: 'LOST', msg: String(e.message) }; }
      if (first.kind === 'WAIT') await s.world.advance(Math.max(1_000, first.resumeAfterMs - s.world.clock.now() + 500));
      const r = await driveCommit(s); tried.push(n);
      expect(r.last.kind, `after the worker was lost before write ${n}`).toBe('COMMITTED'); expect(s.world.meter.kvs.refusedReads).toBe(0);
      expect(lost.writes(), `write ${n} was reached`).toBeGreaterThanOrEqual(n); void kv0;
    }
    expect(tried.length).toBe(writes);
  }, 600_000);

  it('a piece that CHANGES after the check passed it is not re-read at the commit (documented), and the run is then NOT presentable: presentation verifies the stored pieces again', async () => {
    const s = await seedRun(40);
    const a = await driveCommit(s, { stopAfterCalls: 1 }); expect(a.last.kind).toBe('STOPPED');   // parked after the first step: the first pieces are verified and marked
    const d = s.job.checkpoint.datasets.accounts; const man: any = await s.kv.get(manifestKey(deriveDatasetId(JOB, 'accounts')));
    const ref = man.chunks[0]; const key = chunkKeyAddr(deriveDatasetId(JOB, 'accounts'), 0, ref.sha256.slice(0, 8));
    const orig: any = await s.kv.get(key); expect(orig).toBeDefined();
    await s.kv.set(key, { ...orig, items: [{ tampered: true }] });
    const r = await driveCommit(s);
    // the piece sits BEFORE the verified position, so the commit does not read it again ...
    expect(r.last.kind).toBe('COMMITTED');
    // ... but nothing is presented from it: the presentation check reads every piece from the store
    await s.world.advance(120_000);
    const st = await readPublicationStateAcrossMinutes(s);
    expect(st.presentable).toBe(false); expect(st.verification).not.toBe('VERIFIED');
  }, 600_000);

  it('a piece that changes AFTER the verified position is found by the check: INTEGRITY_FAILURE, nothing committed', async () => {
    const s = await seedRun(40);
    const a = await driveCommit(s, { stopAfterCalls: 1 }); expect(a.last.kind).toBe('STOPPED');
    const id = deriveDatasetId(JOB, 'projectRoles'); const man: any = await s.kv.get(manifestKey(id)); const last = man.chunks[man.chunks.length - 1];
    const key = chunkKeyAddr(id, last.index, last.sha256.slice(0, 8)); const orig: any = await s.kv.get(key);
    await s.kv.set(key, { ...orig, items: [{ tampered: true }] });
    const r = await driveCommit(s);
    expect(r.last).toEqual({ kind: 'FAIL', code: 'INTEGRITY_FAILURE' });
    expect((await latestCommittedRun(s.kv))?.runId ?? null).toBeNull();
  }, 600_000);

  it('a run above the final-check ceiling is refused BEFORE any read, with its own name', async () => {
    const s = await seedRun(20); s.job.checkpoint.datasets.accounts.chunksWritten = 2_100; s.job.checkpoint.datasets.projects.chunksWritten = 2_100;
    const before = s.world.meter.kvs.readUnits; const ex = s.mk();
    const r = await ex.commitRun({ job: s.job, holder: { holderId: 'h1', generation: 1 } });
    expect(r).toEqual({ kind: 'FAIL', code: 'FINAL_CHECK_TOO_LARGE' }); expect(s.world.meter.kvs.readUnits).toBe(before);
  });
});

describe('audit round 8, item 6: the opening reads of the final check', () => {
  it('claim an upper bound of the REAL manifest size (never less than what is read), not 24 units each', async () => {
    const s = await seedRun(20);
    for (const kind of s.kinds) {
      const man: any = await s.kv.get(manifestKey(deriveDatasetId(JOB, kind as never))); const real = Math.max(1, Math.ceil(Buffer.byteLength(JSON.stringify(man), 'utf8') / 10_240));
      expect(manifestUnitsUpperBound(man.chunkCount), kind).toBeGreaterThanOrEqual(real); expect(manifestUnitsUpperBound(man.chunkCount), kind).toBeLessThan(24);
    }
  });
  it('when even the opening reads cannot fit one minute the check ends BY NAME before any read', async () => {
    const s = await seedRun(20); const before = s.world.meter.kvs.readUnits;
    const ex = new (CollectionExecutor as any)({ kv: s.ref.kv, store: { getJob: async () => s.job }, clock: { nowMs: () => s.world.clock.now() }, chain: kvChainPort(s.ref.kv), jira: {}, kvReadBudgetPerMinute: 1 } as never) as any;
    const r = await ex.commitRun({ job: s.job, holder: { holderId: 'h1', generation: 1 } });
    expect(r).toEqual({ kind: 'FAIL', code: 'FINAL_CHECK_OPENING_TOO_LARGE' }); expect(s.world.meter.kvs.readUnits).toBe(before);
  });
});

/** readPublicationState reads every piece: spread over minutes by waiting whenever a minute's units are used (the test reader is not the product path). */
async function readPublicationStateAcrossMinutes(s: any) {
  let used = 0; let minute = Math.floor(s.world.clock.now() / 60_000); let gate: Promise<void> = Promise.resolve();
  const spread = { ...s.kv, get: async (k: string) => { await (gate = gate.then(async () => { const m = Math.floor(s.world.clock.now() / 60_000); if (m !== minute) { minute = m; used = 0; } if (used + 24 > 3_600) { await s.world.advance(61_000); minute = Math.floor(s.world.clock.now() / 60_000); used = 0; } used += 24; })); return s.kv.get(k); } };
  return readPublicationState(JOB, spread as never);
}
