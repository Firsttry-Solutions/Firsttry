/** Integration A: publication over the REAL adapters; kill matrix at every write (before and after apply), response-lost reconciliation, periodic reconciler. */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any }));
vi.mock('@forge/kvs', async () => (await import('../../../support/scale/index.mts')).forgeKvsMock(() => H.world));

import { mkRtWorld, realDeps, realKv } from '../../../support/runtimeA/rig.mts';
import { mkInput, FenceDouble } from '../../../__mocks__/publication-harness';
import { publishRun, reconcileDrafts, isPresentable } from '../../../../src/services/enterprise/publicationService';
import { readPublicationState, analyzePublicationOrphans, reconcileChainRegistrations } from '../../../../src/domain/enterprise/publication';
import { createChainPort, readRunAnchor } from '../../../../src/infra/enterprise/chainAdapter';
import { DELETE_JOB_KEY } from '../../../../src/infra/kvlock';

const RUN = 'job_svc00001';
const fresh = () => { const w = mkRtWorld(vi); H.world = w; return w; };
const input = () => mkInput(RUN);
const chainRunEntries = (w: any) => w.kvs.rawKeys('ft:chain:v2:e:').map((k: string) => w.kvs.rawGet(k)).filter((e: any) => e.kind === 'RUN_MANIFEST');

async function cleanWriteCount(): Promise<number> {
  const w = fresh(); const f = new FenceDouble();
  const r = await w.runAsync(() => publishRun(input(), realDeps(w, f.acquire())));
  expect(r.value).toMatchObject({ status: 'COMMITTED' });
  return w.meter.writeOps().length;
}

describe('happy path over the real adapters', () => {
  it('commits, registers once in the real chain, is presentable, anchor verified, zero orphans', async () => {
    const w = fresh(); const f = new FenceDouble(); const clock = { nowMs: () => w.clock.now() };
    const r = await w.runAsync(() => publishRun(input(), realDeps(w, f.acquire())));
    expect(r.value).toMatchObject({ status: 'COMMITTED', replay: false });
    const { kv } = realKv(w);
    expect(await isPresentable(RUN, kv)).toBe(true);
    expect(chainRunEntries(w)).toHaveLength(1);
    expect((await readRunAnchor(RUN, kv, clock)).state).toBe('ANCHOR_VERIFIED');
    expect((await analyzePublicationOrphans(kv)).undeclared).toEqual([]);
    const second = await w.runAsync(() => publishRun(input(), realDeps(w, f.acquire())));
    expect(second.value).toMatchObject({ status: 'REPLAY_COMMITTED' }); expect(chainRunEntries(w)).toHaveLength(1);
  });
  it('refuses while a deletion job is open and writes nothing', async () => {
    const w = fresh(); w.kvs.rawSet(DELETE_JOB_KEY, { jobId: 'x' });
    const r = await w.runAsync(() => publishRun(input(), realDeps(w, new FenceDouble().acquire())));
    expect(r.value).toMatchObject({ status: 'REFUSED', code: 'DELETION_IN_PROGRESS' }); expect(w.meter.writeOps()).toHaveLength(0);
  });
  it('hostile: a different content under the same job id is a conflict; a stale fence writes nothing', async () => {
    const w = fresh(); const f = new FenceDouble();
    await w.runAsync(() => publishRun(input(), realDeps(w, f.acquire())));
    const other = mkInput(RUN, ['accounts'], 10);
    expect((await w.runAsync(() => publishRun(other, realDeps(w, f.acquire())))).value).toMatchObject({ status: 'REFUSED', code: 'JOB_CONTENT_CONFLICT' });
    const w2 = fresh(); const f2 = new FenceDouble(); const stale = f2.acquire(); f2.acquire();
    expect((await w2.runAsync(() => publishRun(input(), realDeps(w2, stale)))).value).toMatchObject({ status: 'REFUSED', code: 'STALE_FENCE' });
    expect(w2.meter.writeOps()).toHaveLength(0);
  });
});

describe('kill matrix: the invocation is killed before / after EVERY write of publication + chain + commit', () => {
  it('after every kill: nothing incomplete is presentable; the same call resumes to exactly one commit and one chain entry; zero orphans', async () => {
    const n = await cleanWriteCount();
    expect(n).toBeGreaterThan(10);
    for (const when of ['before', 'after'] as const) for (let k = 1; k <= n; k++) {
      const w = fresh(); const f = new FenceDouble(); const { kv } = realKv(w);
      if (when === 'before') w.faults.killBeforeWrite(k); else w.faults.killAfterWrite(k);
      const killed = await w.runAsync(() => publishRun(input(), realDeps(w, f.acquire())));
      expect(killed.status, `${when} ${k}`).toBe('KILLED_FAULT');
      w.faults.clear();
      const st = await readPublicationState(RUN, kv);
      const committedNow = when === 'after' && k === n;
      expect(st.presentable, `${when} ${k}`).toBe(committedNow);
      if (!committedNow) expect(st.phase === 'COMMITTED').toBe(false);
      const again = await w.runAsync(() => publishRun(input(), realDeps(w, f.acquire())));
      expect(again.value, `${when} ${k}`).toMatchObject({ status: committedNow ? 'REPLAY_COMMITTED' : 'COMMITTED' });
      expect(await isPresentable(RUN, kv)).toBe(true);
      expect(chainRunEntries(w), `${when} ${k}`).toHaveLength(1);
      expect((await analyzePublicationOrphans(kv)).undeclared, `${when} ${k}`).toEqual([]);
      const rec = await reconcileChainRegistrations(kv, createChainPort({ clock: { nowMs: () => w.clock.now() } }));
      expect(rec.entries.every((e) => e.state === 'CONSISTENT' || e.state === 'NOT_A_RUN_REGISTRATION'), `${when} ${k}`).toBe(true);
    }
  }, 120_000);

  it('after every kill, the periodic reconciler either finishes the run or abandons and sweeps it; never a half-committed run', async () => {
    const n = await cleanWriteCount();
    for (let k = 1; k < n; k++) {
      const w = fresh(); const f = new FenceDouble(); const { kv } = realKv(w);
      w.faults.killAfterWrite(k);
      await w.runAsync(() => publishRun(input(), realDeps(w, f.acquire())));
      w.faults.clear();
      await w.advance(2 * 3_600_000);
      const r = await w.runAsync(() => reconcileDrafts(realDeps(w, f.acquire()), { leaseWindowMs: 3_600_000 }));
      expect(r.status).toBe('COMPLETED');
      const st = await readPublicationState(RUN, kv);
      if (st.phase === 'COMMITTED') expect(st.presentable, `k=${k}`).toBe(true);
      else expect(st.phase === 'ABANDONED' || st.phase === 'NO_JOB', `k=${k} ${st.phase}`).toBe(true);
      expect((await analyzePublicationOrphans(kv)).undeclared.filter((x) => !x.startsWith('ft:gov:v1:run:')), `k=${k}`).toEqual([]);
    }
  }, 120_000);
});

describe('response lost after an applied write (FaultPlan failWrite when=after)', () => {
  it('at every write index the service returns COMMITTED/REPLAY or a resumable INTERRUPTED, never a thrown failure, and never presents an incomplete run', async () => {
    const n = await cleanWriteCount();
    const seen = new Set<string>();
    for (let k = 1; k <= n; k++) {
      const w = fresh(); const f = new FenceDouble(); const { kv } = realKv(w);
      w.faults.failWrite(k, { when: 'after' });
      const r = await w.runAsync(() => publishRun(input(), realDeps(w, f.acquire())));
      expect(r.status, `k=${k}`).toBe('COMPLETED');
      const v: any = r.value; seen.add(v.status);
      expect(['COMMITTED', 'REPLAY_COMMITTED', 'INTERRUPTED']).toContain(v.status);
      expect(await isPresentable(RUN, kv), `k=${k}`).toBe(v.status !== 'INTERRUPTED');
      w.faults.clear();
      const fin = await w.runAsync(() => publishRun(input(), realDeps(w, f.acquire())));
      expect(['COMMITTED', 'REPLAY_COMMITTED']).toContain((fin.value as any).status);
      expect(chainRunEntries(w)).toHaveLength(1);
    }
    expect(seen.has('REPLAY_COMMITTED')).toBe(true);
  }, 120_000);
  it('the commit-applied-but-response-lost case returns REPLAY_COMMITTED with reconciled=true', async () => {
    const n = await cleanWriteCount();
    const w = fresh(); w.faults.failWrite(n, { when: 'after' });
    const r: any = (await w.runAsync(() => publishRun(input(), realDeps(w, new FenceDouble().acquire())))).value;
    expect(r).toMatchObject({ status: 'REPLAY_COMMITTED', reconciled: true, replay: true });
  });
});

describe('periodic reconciler', () => {
  it('leaves a young DRAFT alone, handles unreadable records without touching them, and is bounded', async () => {
    const w = fresh(); const f = new FenceDouble();
    w.faults.killAfterWrite(3); await w.runAsync(() => publishRun(input(), realDeps(w, f.acquire()))); w.faults.clear();
    w.kvs.rawSet('ft:gov:v1:job:junk00001', { junk: true });
    const r: any = (await w.runAsync(() => reconcileDrafts(realDeps(w, f.acquire()), { leaseWindowMs: 3_600_000 }))).value;
    expect(r).toMatchObject({ withinLease: 1, unreadable: 1, finished: 0, abandoned: 0, stoppedBy: 'DONE' });
    expect(w.kvs.rawHas('ft:gov:v1:job:junk00001')).toBe(true);
    const b: any = (await w.runAsync(() => reconcileDrafts(realDeps(w, f.acquire()), { leaseWindowMs: 3_600_000, maxJobs: 1 }))).value;
    expect(b.stoppedBy).toBe('BUDGET');
    await expect(reconcileDrafts(realDeps(w, f.acquire()), { leaseWindowMs: 5 })).rejects.toThrow('RECONCILE_LEASE_WINDOW_INVALID');
  });
  it('a rate limit stops the pass with a resumable result', async () => {
    const w = fresh(); const f = new FenceDouble();
    w.faults.killAfterWrite(3); await w.runAsync(() => publishRun(input(), realDeps(w, f.acquire()))); w.faults.clear(); await w.advance(2 * 3_600_000);
    const deps = realDeps(w, f.acquire());
    const rl = Object.assign(new Error('rl'), { code: 'RATE_LIMITED', extra: { retryAfterSec: 7 } });
    const kv2 = { ...deps.kv, delete: async () => { throw rl; }, set: async () => { throw rl; } };
    const r: any = (await w.runAsync(() => reconcileDrafts({ ...deps, kv: kv2 as any }, { leaseWindowMs: 3_600_000 }))).value;
    expect(r.stoppedBy).toBe('RATE_LIMITED'); expect(r.retryAfterSeconds).toBe(7);
  });
});
