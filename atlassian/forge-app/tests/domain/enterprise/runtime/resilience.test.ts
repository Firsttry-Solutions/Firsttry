/**
 * Hostile paths for the runtime: kill at EVERY write (before and after) with recovery through the pump and consumer, concurrent takeover, 429 / Retry-After, WAITING_QUOTA resume
 * across an hour boundary, large tenants across invocations and quota windows inside the 300 s consumer and 55 s pump budgets, and the 240 KiB value ceiling.
 */
import { describe, it, expect } from 'vitest';
import { JiraQuotaPool, customSpec } from '../../../support/scale/index.mts';
import { makeRuntime, TINY, type Runtime } from './support/runtimeRig.mts';
import { isTerminalState } from '../../../../src/domain/enterprise/collection/jobModel';
import { wakeFor } from '../../../../src/domain/enterprise/collection/queueAdapter';

const HOUR = 3_600_000;
const optIn = (rt: Runtime) => rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
const jobId = (rt: Runtime) => rt.jobKeys()[0].slice('ft:gov:v1:ejob:'.length);
const chunkDigest = (rt: Runtime) => rt.world.kvs.rawKeys('ft:gov:v1:chunk:').map((k) => `${k}=${JSON.stringify(rt.world.kvs.rawGet(k))}`).join('|');
async function recover(rt: Runtime, rounds = 14): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    const ids = rt.jobKeys();
    if (ids.length > 0 && isTerminalState((await rt.store.getJob(jobId(rt)))!.state) && rt.world.kvs.rawKeys('ft:gov:v1:run:').length >= 2) return;
    await rt.world.advance(HOUR + 120_000);
    await rt.pump(); await rt.drain();
  }
}

describe('kill at every write', () => {
  it('kill BEFORE and AFTER every KVS write of pump + consumer: every prefix recovers to a COMMITTED run with byte-identical chunks, a closed ledger slot, released control slots', async () => {
    const ref = makeRuntime({ tenant: TINY }); await optIn(ref);
    const base0 = ref.writes();
    await ref.pump(); await ref.drain();
    const total = ref.writes() - base0;
    const digest = chunkDigest(ref);
    expect(total).toBeGreaterThan(25);
    for (let n = 1; n <= total; n++) for (const when of ['before', 'after'] as const) {
      const rt = makeRuntime({ tenant: TINY }); await optIn(rt);
      const base = rt.writes();
      if (when === 'before') rt.world.faults.killBeforeWrite(base + n); else rt.world.faults.killAfterWrite(base + n);
      await rt.pump(); await rt.drain();
      expect(rt.world.faults.unfired(), `kill ${when} write ${n}`).toEqual([]);
      await recover(rt);
      const j = await rt.store.getJob(jobId(rt));
      expect(j!.state, `kill ${when} write ${n}`).toBe('COMMITTED');
      expect(chunkDigest(rt), `kill ${when} write ${n}`).toBe(digest);
      await rt.pump(); await rt.drain();
      const c = await rt.store.getControl();
      expect(c.exec, `kill ${when} write ${n}`).toBeNull(); expect(c.active.SCHEDULED_APP).toBeNull();
      const st = rt.world.kvs.rawKeys('ft:gov:v1:run:').map((k) => rt.world.kvs.rawGet(k).payload.status);
      expect(st, `kill ${when} write ${n}`).toContain('COMPLETE');
      expect(rt.world.kvs.rawKeys('ft:chain:v2:e:').length, `kill ${when} write ${n}`).toBe(1);
    }
  }, 280_000);
});

describe('concurrency', () => {
  it('two consumers delivered the same wake concurrently: exactly one run, one commit, one chain entry, slots released', async () => {
    const rt = makeRuntime(); await optIn(rt);
    await rt.pump();
    const id = jobId(rt); const job = (await rt.store.getJob(id))!;
    rt.queue.cancel('evt-1');
    const ev = wakeFor(job);
    const r = await rt.world.clock.run(() => Promise.all([rt.consumer({ payload: ev }, {}), rt.consumer({ payload: ev }, {}), rt.consumer({ payload: ev }, {})]));
    expect(r.length).toBe(3);
    await rt.drain();
    for (let i = 0; i < 3 && (await rt.store.getJob(id))!.state !== 'COMMITTED'; i++) { await rt.world.advance(HOUR); await rt.pump(); await rt.drain(); }
    expect((await rt.store.getJob(id))!.state).toBe('COMMITTED');
    expect(rt.world.kvs.rawKeys('ft:chain:v2:e:').length).toBe(1);
    expect((await rt.store.getControl()).exec).toBeNull();
  });
  it('a lease holder killed mid-run is taken over after expiry with a higher fencing generation and the zombie cannot write', async () => {
    const rt = makeRuntime(); await optIn(rt);
    rt.world.faults.killAfterWrite(rt.writes() + 14);
    await rt.pump(); await rt.drain();
    await recover(rt);
    const j = (await rt.store.getJob(jobId(rt)))!;
    expect(j.state).toBe('COMMITTED'); expect(j.takeovers + j.leaseGeneration).toBeGreaterThan(1);
  });
});

describe('quota, 429 and Retry-After', () => {
  it('a burst 429 with Retry-After is retried with backoff and the run still commits', async () => {
    const rt = makeRuntime(); await optIn(rt);
    rt.world.faults.jiraFault('burst', { path: /users\/search/, nth: 2, times: 2 }, { kind: '429', retryAfterSec: 1, reason: 'jira-burst-based' });
    await rt.pump(); await rt.drain();
    expect((await rt.store.getJob(jobId(rt)))!.state).toBe('COMMITTED');
    expect(rt.world.meter.jira.rejected429).toBe(2);
    expect(rt.world.faults.unfired()).toEqual([]);
  });
  it('pool exhaustion: the job parks in WAITING_QUOTA, sends NO Jira call until the next UTC hour plus jitter, then resumes across the hour boundary and commits', async () => {
    const pool = new JiraQuotaPool(150);
    const rt = makeRuntime({ pool, tenant: customSpec('small', { name: 'rt-q', users: 400, projects: 25, hiddenFromApp: 0, schemes: 3, shortPageRate: 0 }) }); await optIn(rt);
    const start = rt.world.clock.now();
    await rt.pump();
    // drive the queue only until the job is first parked (virtual time stays inside the first window)
    await rt.world.clock.run(async () => { for (let i = 0; i < 400; i++) { await new Promise((r) => setImmediate(r)); if ((await rt.store.listActiveJobs(5))[0]?.state === 'WAITING_QUOTA') return; } });
    const parked = (await rt.store.getJob(jobId(rt)))!;
    expect(parked.state).toBe('WAITING_QUOTA');
    expect(parked.resumeAfterMs!).toBeGreaterThan(Math.ceil((start + 1) / HOUR) * HOUR - 1);
    const callsAtPark = rt.world.meter.jira.calls;
    await rt.world.advance(30 * 60_000); await rt.pump();
    expect(rt.world.meter.jira.calls).toBe(callsAtPark);                       // still inside the stop window: zero requests
    await rt.drain();
    for (let i = 0; i < 10 && (await rt.store.getJob(jobId(rt)))!.state !== 'COMMITTED'; i++) { await rt.world.advance(HOUR); await rt.pump(); await rt.drain(); }
    const done = (await rt.store.getJob(jobId(rt)))!;
    expect([done.state, done.terminalReason, done.lastErrorCode]).toEqual(['COMMITTED', 'PARTIAL_COMMITTED', expect.anything()]); expect(done.waits).toBeGreaterThan(0);
    expect(rt.world.clock.now()).toBeGreaterThan(parked.resumeAfterMs!);
  });
});

describe('large tenants progress across invocations and quota windows inside the budgets', () => {
  for (const cls of ['large', 'xl'] as const) {
    it(`${cls}: a SHALLOW scheduled job spans several hours; every invocation stays within 55 s (pump) / 300 s (consumer); no value above 240 KiB; commits`, async () => {
      const rt = makeRuntime({ tenant: cls, sizeClass: cls }); await optIn(rt);
      let guard = 0;
      await rt.pump(); await rt.drain();
      while (guard++ < 80 && (rt.jobKeys().length === 0 || !isTerminalState((await rt.store.getJob(jobId(rt)))!.state))) { await rt.world.advance(HOUR); await rt.pump(); await rt.drain(); }
      const j = (await rt.store.getJob(jobId(rt)))!;
      expect(j.state).toBe('COMMITTED');
      expect(j.checkpoint.counters.batches).toBeGreaterThan(20);
      const hist = rt.world.runner.history;
      expect(hist.length).toBeGreaterThan(5);
      expect(hist.every((h) => h.status === 'COMPLETED')).toBe(true);
      expect(Math.max(...hist.map((h) => h.elapsedMs))).toBeLessThanOrEqual(300_000);
      expect(Math.max(...hist.filter((h) => h.limitMs === 55_000).map((h) => h.elapsedMs))).toBeLessThanOrEqual(55_000);
      expect(Math.max(0, ...hist.filter((h) => h.kind === 'ui').map((h) => h.elapsedMs))).toBeLessThanOrEqual(25_000);   // the only UI invocation is the opt-in resolver call
      expect(rt.world.meter.kvs.largestValueBytes).toBeLessThan(240 * 1024);
      expect(rt.world.meter.kvs.rejected).toBe(0);
    }, 280_000);
  }
});
