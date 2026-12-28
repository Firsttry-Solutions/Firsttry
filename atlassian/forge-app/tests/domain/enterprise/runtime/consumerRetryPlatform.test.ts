/**
 * (read-only analysis at 89d1026a): the documented Forge async-events retry (24 h retention, extended to at most 96 h, backoff up to ~15 min) versus the harness
 * assumption "a consumer that throws or is killed is NOT redelivered". FakeQueue.enablePlatformRetry() models the documented behaviour. These tests REPORT behaviour; each
 * records measured values in the assertion message so a failure is evidence, not a verdict.
 */
import { describe, it, expect } from 'vitest';
import { makeRuntime, type Runtime } from './support/runtimeRig.mts';
import { sha256Hex } from '../../../../src/domain/enterprise/canonical';
import { canonicalJson } from '../../../../src/domain/enterprise/canonical';
import { customSpec } from '../../../support/scale/index.mts';

const H = 3_600_000;
async function scheduledJob(rt: Runtime) {
  await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  rt.queue.enablePlatformRetry();
  const r = await rt.pump(); expect(r.status).toBe('COMPLETED');
}

describe('DEF-42 documented platform retry of a failing consumer', () => {
  it('20a. consumer that always throws after real work: deliveries stay bounded and run seconds are reported', async () => {
    const rt = makeRuntime();
    await scheduledJob(rt);
    const real = rt.consumer;
    let tries = 0;
    rt.queue.setConsumer(async ({ body, attempt }) => { tries++; await real({ payload: body, retryContext: { retryCount: attempt - 1 } } as any, { cloudId: 'x' }); throw new Error('simulated timeout after work'); });
    await rt.drain();
    const secs = rt.queue.runSeconds();
    const jobs = rt.jobKeys(); const manifests = [...(((rt.world.kvs as any).kv?.keys?.() ?? []) as Iterable<string>)].filter((k) => k.includes('runmanifest')).length;
    console.log(`DEF42-20a deliveries=${tries} runSeconds=${secs} jiraCalls=${rt.world.meter.jira.calls} jobs=${jobs.length} manifests=${manifests} worstCaseGBs(300s x ${tries} x 0.5GB)=${300 * tries * 0.5}`);
    expect(jobs.length).toBe(1);
    expect(tries, 'platform redeliveries of a consumer that throws: no product-side delivery limit (documented retry ~15 min for 24 h)').toBeLessThanOrEqual(12);
  });
  it('20b. licence lapse before redelivery: no Jira work after the lapse', async () => {
    const rt = makeRuntime();
    await scheduledJob(rt);
    const real = rt.consumer;
    let first = true;
    rt.queue.setConsumer(async ({ body, attempt }) => { if (first) { first = false; throw new Error('killed before work'); } return real({ payload: body, retryContext: { retryCount: attempt - 1 } } as any, { cloudId: 'x' }) as any; });
    rt.state.license = { active: false, isEvaluation: false } as any;
    const calls0 = rt.world.meter.jira.calls;
    await rt.drain();
    expect(rt.world.meter.jira.calls - calls0, 'Jira calls after lapse').toBe(0);
  });
  it('21. a new pump wake restarts the cyclic push count (documented cyclic limit is per initial invocation): UNVERIFIED against the platform, harness restarts it', async () => {
    const rt = makeRuntime();
    await scheduledJob(rt);
    await rt.drain();
    const m = rt.world.meter.queue;
    console.log(`consumer-retry-21 maxCyclicDepth=${m.maxCyclicDepth} pushes=${m.pushes}`);
    expect(m.maxCyclicDepth).toBeLessThan(1000);
  });
  it('22. pump cut at 55 s: no platform retry for a scheduled trigger; the next hourly wake does the work once', async () => {
    const rt = makeRuntime();
    await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
    const r1 = await rt.world.runAsync(async () => { await rt.world.clock.sleep(60_000); }, { limitMs: 55_000 });
    expect(r1.status).toBe('KILLED_TIMEOUT');
    await rt.drain();
    expect(rt.jobKeys().length).toBe(0);
    await rt.world.clock.run(rt.world.clock.sleep(H));
    const r2 = await rt.pump(); expect(r2.status).toBe('COMPLETED');
    await rt.drain();
    expect(rt.jobKeys().length).toBe(1);
  });
  it('23. per-invocation logging: fewer than 100 log lines per started minute and under 200 KB', async () => {
    const rt = makeRuntime();
    await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
    const lines: string[] = [];
    const orig = [console.log, console.info, console.warn, console.error];
    for (const k of ['log', 'info', 'warn', 'error'] as const) (console as any)[k] = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
    try { await rt.pump(); await rt.drain(); } finally { [console.log, console.info, console.warn, console.error] = orig as any; (console as any).log = orig[0]; (console as any).info = orig[1]; (console as any).warn = orig[2]; (console as any).error = orig[3]; }
    const bytes = lines.reduce((s, l) => s + Buffer.byteLength(l), 0);
    expect(lines.length, `lines=${lines.length}`).toBeLessThan(100);
    expect(bytes, `bytes=${bytes}`).toBeLessThan(200_000);
  });
});

// ---- batch 2: late / duplicate / lapsed wakes, trigger doubling (read-only analysis, report measured values) ----
async function captured(rt: Runtime) {
  rt.queue.enablePlatformRetry();
  const bodies: unknown[] = [];
  rt.queue.setConsumer(async ({ body }) => { bodies.push(body); });
  await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  const r = await rt.pump(); expect(r.status).toBe('COMPLETED');
  await rt.drain();
  expect(bodies.length).toBeGreaterThan(0);
  const id = rt.jobKeys()[0].slice('ft:gov:v1:ejob:'.length);
  return { bodies, id };
}
const deliver = (rt: Runtime, body: unknown) => rt.world.runAsync(() => rt.consumer({ payload: body } as any, { cloudId: 'x' }) as any, { limitMs: 300_000 });
const jobState = async (rt: Runtime, id: string) => (await rt.store.getJob(id))?.state;

describe('late and duplicate wakes (21)', () => {
  for (const [label, hours, expectWork] of [['2 h late', 2, true], ['30 h late (after 24 h retention, delivered anyway)', 30, true], ['80 h late (job deadline 72 h passed)', 80, false]] as const) {
    it(`21. ${label}: ${expectWork ? 'job commits once' : 'job expires, no Jira call'}`, async () => {
      const rt = makeRuntime(); const { bodies, id } = await captured(rt);
      await rt.world.clock.run(rt.world.clock.sleep(hours * H));
      const c0 = rt.world.meter.jira.calls;
      const res = await deliver(rt, bodies[0]);
      const state = await jobState(rt, id);
      console.log(`consumer-retry-21 ${label}: status=${res.status} state=${state} jiraCalls=${rt.world.meter.jira.calls - c0}`);
      if (expectWork) { expect(state).toBe('COMMITTED'); } else { expect(rt.world.meter.jira.calls - c0, 'Jira calls after job deadline').toBe(0); expect(state).not.toBe('COMMITTED'); }
    });
  }
  it('21. duplicate delivery of the same wake: second delivery does no further Jira work and the job stays COMMITTED', async () => {
    const rt = makeRuntime(); const { bodies, id } = await captured(rt);
    await rt.world.clock.run(rt.world.clock.sleep(2 * H));
    await deliver(rt, bodies[0]); const c1 = rt.world.meter.jira.calls; const writes1 = rt.writes();
    await deliver(rt, bodies[0]);
    console.log(`consumer-retry-21 duplicate: extraJira=${rt.world.meter.jira.calls - c1} extraWrites=${rt.writes() - writes1} state=${await jobState(rt, id)}`);
    expect(rt.world.meter.jira.calls - c1).toBe(0);
  });
  it('21. licence lost then back while a wake waits: the wake runs only under the original authorisation (no work while lapsed)', async () => {
    const rt = makeRuntime(); const { bodies, id } = await captured(rt);
    await rt.world.clock.run(rt.world.clock.sleep(2 * H));
    rt.state.license = { active: false, isEvaluation: false } as any;
    const c0 = rt.world.meter.jira.calls; await deliver(rt, bodies[0]);
    const lapsedCalls = rt.world.meter.jira.calls - c0; const s1 = await jobState(rt, id);
    rt.state.license = { active: true, isEvaluation: false } as any;
    await deliver(rt, bodies[0]);
    console.log(`consumer-retry-21 licence: lapsedJira=${lapsedCalls} stateLapsed=${s1} stateBack=${await jobState(rt, id)}`);
    expect(lapsedCalls).toBe(0);
  });
  it('21. schedule switched off while a wake waits: no Jira call', async () => {
    const rt = makeRuntime(); const { bodies, id } = await captured(rt);
    await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 1, scheduleEnabled: false, collectionEnabled: false });
    const c0 = rt.world.meter.jira.calls; await deliver(rt, bodies[0]);
    console.log(`consumer-retry-21 switchoff: jira=${rt.world.meter.jira.calls - c0} state=${await jobState(rt, id)}`);
    expect(rt.world.meter.jira.calls - c0).toBe(0);
  });
  it('21. deletion in progress while a wake waits: no Jira call', async () => {
    const rt = makeRuntime(); const { bodies, id } = await captured(rt);
    rt.state.deletion = true;
    const c0 = rt.world.meter.jira.calls; await deliver(rt, bodies[0]);
    console.log(`consumer-retry-21 deletion: jira=${rt.world.meter.jira.calls - c0} state=${await jobState(rt, id)}`);
    expect(rt.world.meter.jira.calls - c0).toBe(0);
  });
});

describe('scheduled trigger (24)', () => {
  it('24. doubled hourly wake: exactly one job and one run', async () => {
    const rt = makeRuntime();
    await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
    await Promise.all([rt.pump(), rt.pump()]); await rt.drain();
    console.log(`consumer-retry-24 doubled: jobs=${rt.jobKeys().length}`);
    expect(rt.jobKeys().length).toBe(1);
  });
  it('24. pump cut mid-way (5..50 s) at every point: next hourly wake yields at most one committed run, never two', async () => {
    for (const cut of [1_000, 5_000, 20_000, 50_000]) {
      const rt = makeRuntime();
      await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
      const r = await rt.world.runAsync(() => rt.scheduled({}, { cloudId: 'x' }) as any, { limitMs: cut });
      await rt.drain(); await rt.world.clock.run(rt.world.clock.sleep(H)); await rt.pump(); await rt.drain();
      console.log(`consumer-retry-24 cut=${cut} first=${r.status} jobs=${rt.jobKeys().length}`);
      expect(rt.jobKeys().length).toBeLessThanOrEqual(1);
    }
  });
});

describe('one storage 503 at write k of a consumer delivery', () => {
  it('sweep k=1..14: report time to COMMITTED, deliveries, state after the app-level retry (measured)', async () => {
    const out: string[] = [];
    for (let k = 1; k <= 14; k++) {
      const rt = makeRuntime(); const { bodies, id } = await captured(rt);
      await rt.world.clock.run(rt.world.clock.sleep(20 * 60_000));
      const real = rt.consumer; const seen: Array<{ t: number; attempt: number }> = [];
      rt.queue.setConsumer(async ({ body, attempt }) => { seen.push({ t: rt.world.clock.now(), attempt }); return real({ payload: body, retryContext: { retryCount: attempt - 1 } } as any, { cloudId: 'x' }) as any; });
      const base = rt.world.meter.writeOps().length;
      const err = Object.assign(new Error('storage 503'), { status: 503 });
      rt.world.faults.failWrite(base + k, { when: 'before', error: err });
      const t0 = rt.world.clock.now();
      rt.queue.push([bodies[0]]); await rt.drain();
      let st = await jobState(rt, id); const afterRetry = st; let hours = 0;
      const fired = rt.world.faults.kvs.every((r) => r.fired > 0);
      while (st !== 'COMMITTED' && hours < 4) { await rt.world.clock.run(rt.world.clock.sleep(H)); await rt.pump(); await rt.drain(); st = await jobState(rt, id); hours++; }
      const mins = Math.round((rt.world.clock.now() - t0) / 60_000);
      out.push(`k=${k} fired=${fired} deliveries=${seen.length} stateAfterRetries=${afterRetry} final=${st} pumpWakesNeeded=${hours} elapsedMin=${mins}`);
    }
    console.log('consumer-retry-3\n' + out.join('\n'));
    expect(out.length).toBe(14);
  });
});

  async function trial(k: number | null, mutate: boolean, kill = false, sizeClass?: 'small' | 'medium' | 'large' | 'xl') {
  const rt = makeRuntime(sizeClass ? { sizeClass } : {}); const { bodies, id } = await captured(rt);
  await rt.world.clock.run(rt.world.clock.sleep(20 * 60_000));
  const real = rt.consumer;
  rt.queue.setConsumer(async ({ body, attempt }) => real({ payload: body, retryContext: { retryCount: attempt - 1 } } as any, { cloudId: 'x' }) as any);
  if (k !== null) {
    const base = rt.world.meter.writeOps().length;
    if (kill) rt.world.faults.killBeforeWrite(base + k); else rt.world.faults.failWrite(base + k, { when: 'before', error: Object.assign(new Error('storage 503'), { status: 503 }) });
  }
  rt.queue.push([bodies[0]]); await rt.drain();
  if (mutate) { const t = (rt.world.jira as any).current; const a = t.accounts.find((x: any) => x.active && x.accountType === 'atlassian'); a.active = false; }
  let hours = 0, st = await jobState(rt, id);
  while (!['COMMITTED', 'FAILED', 'PARTIAL', 'ABANDONED', 'EXPIRED'].includes(String(st)) && hours < 16) { await rt.world.clock.run(rt.world.clock.sleep(H)); await rt.pump(); await rt.drain(); st = await jobState(rt, id); hours++; }
  const job: any = await rt.store.getJob(id);
  const keys: string[] = (rt.world.kvs as any).rawKeys ? (rt.world.kvs as any).rawKeys() : [];
  const cls = (k2: string) => k2.includes('chunk') ? 'chunk' : k2.includes('manifest') ? 'manifest' : k2.includes('run') ? 'run' : 'other';
  const tally: Record<string, number> = {}; for (const k2 of keys) tally[cls(k2)] = (tally[cls(k2)] ?? 0) + 1;
  return { st, hours, err: job?.lastErrorCode, terminal: job?.terminalReason, attempts: job?.attempts, tally, datasets: job?.checkpoint?.datasets ? Object.fromEntries(Object.entries(job.checkpoint.datasets).map(([n, d]: any) => [n, `${d.status}/chunks=${d.chunksWritten}`])) : null };
}

describe('interruption after a chunk is stored, before the checkpoint, then one account changes in Jira', () => {
  it('sweep write position k=1..30 with Jira changed vs unchanged: report every position that ends FAILED/PARTIAL (measured)', async () => {
    const lines: string[] = []; let bad = 0, badUnchanged = 0;
    for (let k = 1; k <= 30; k++) {
      const a = await trial(k, true); const b = await trial(k, false);
      if (a.st !== 'COMMITTED') bad++; if (b.st !== 'COMMITTED') badUnchanged++;
      if (a.st !== 'COMMITTED' || b.st !== 'COMMITTED') lines.push(`k=${k} changed:${a.st}/${a.err}/${a.terminal}/attempts=${a.attempts}/h=${a.hours}  unchanged:${b.st}/${b.err}/h=${b.hours}`);
    }
    console.log(`interruption positions=30 notCommitted(changed)=${bad} notCommitted(unchanged)=${badUnchanged}\n${lines.join('\n')}`);
    expect(bad, 'interrupted runs with changed Jira data that did not commit').toBe(0);
  });
});

describe('interruption by size class and storage state after failure', () => {
  for (const sc of ['small', 'medium', 'large', 'xl'] as const) {
    it(`size ${sc}: positions 1..30 changed vs unchanged; storage state of the first failing position`, async () => {
      const bad: string[] = []; let first: any = null;
      for (let k = 1; k <= 30; k++) { const a = await trial(k, true, false, sc); const b = await trial(k, false, false, sc); if (a.st !== 'COMMITTED' || b.st !== 'COMMITTED') { bad.push(`k=${k} ch:${a.st} un:${b.st}`); if (!first && a.st !== 'COMMITTED') first = a; } }
      console.log(`consumer-retry-size ${sc} notCommitted=[${bad.join('; ')}] state=${JSON.stringify(first && { st: first.st, attempts: first.attempts, tally: first.tally, datasets: first.datasets })}`);
      expect(bad.length).toBe(0);
    });
  }
});

describe('an early account leaves the Jira list while it is being read', () => {
  it('scheduled run: stored accounts vs live list, and the coverage label', async () => {
    const rt = makeRuntime({ tenant: customSpec('medium', { name: 'rt-moving', users: 1200, projects: 20, hiddenFromApp: 0, schemes: 2, shortPageRate: 0 }) });
    const { bodies, id } = await captured(rt);
    await rt.world.clock.run(rt.world.clock.sleep(20 * 60_000));
    const t: any = (rt.world.jira as any).current; const origSearch = rt.ports.jira.usersSearch; let calls = 0; let removed = ''; const returned = new Set<string>();
    (rt.ports.jira as any).usersSearch = async (s: number, m: number) => { const r: any = await origSearch(s, m); calls++; let body: any = r; try { if (r && typeof r.json === 'function') body = await r.json(); } catch { /* ignore */ } for (const u of (Array.isArray(body) ? body : body?.values ?? body?.body ?? body?.data ?? [])) if (u?.accountId) returned.add(String(u.accountId)); if (calls === 1) { const i = t.accounts.findIndex((a: any) => a.accountType === 'atlassian'); removed = t.accounts[i].accountId; t.accounts.splice(i, 1); } return r; };
    const real = rt.consumer;
    rt.queue.setConsumer(async ({ body, attempt }) => real({ payload: body, retryContext: { retryCount: attempt - 1 } } as any, { cloudId: 'x' }) as any);
    rt.queue.push([bodies[0]]); await rt.drain();
    for (let h = 0; h < 6 && (await jobState(rt, id)) !== 'COMMITTED'; h++) { await rt.world.clock.run(rt.world.clock.sleep(H)); await rt.pump(); await rt.drain(); }
    const kv: any = rt.world.kvs; const stored = new Set<string>(); let manifest: any = null;
    for (const k of kv.rawKeys()) { const v = kv.rawGet(k); if (v && Array.isArray(v.items) && v.datasetId?.includes) { for (const it of v.items) if (it && typeof it.accountId === 'string') stored.add(it.accountId); } if (v && Array.isArray(v.datasets) && v.collectionContext) manifest = v; }
    for (const k of kv.rawKeys()) { const v = kv.rawGet(k); if (v && Array.isArray(v.items) && v.items[0] && v.items[0].projectId === undefined) { console.log('list-change-sample', k.slice(0, 60), JSON.stringify(v.items[0]).slice(0, 200)); break; } }
    const live = new Set<string>(t.accounts.map((a: any) => a.accountId));
    const missing = [...live].filter((x) => !returned.has(x)); const stale = [...returned].filter((x) => !live.has(x)); let storedCount = 0; for (const k of kv.rawKeys()) { const v = kv.rawGet(k); if (v && Array.isArray(v.items) && v.items[0] && v.items[0].projectId === undefined && v.items[0].accountType) storedCount += v.items.length; }
    const cov = manifest?.datasets?.find((d: any) => d.datasetKind === 'accounts')?.coverageState;
    console.log(`list-change job=${await jobState(rt, id)} liveNow=${live.size} storedCount=${storedCount} returnedIds=${returned.size} missingLive=${missing.length} storedButRemoved=${stale.length}(${stale.includes(removed)}) accountsCoverage=${cov}`);
    expect(!(cov === 'COMPLETE' && missing.length > 0), 'list marked COMPLETE although a live account is missing').toBe(true);
  });
});

describe('fencing: worker 1 stalls at a chosen write; worker 2 starts after the 120 s lease; worker 1 then resumes and must change nothing', () => {
  for (const point of ['chunk', 'manifest', 'cas1', 'cas2', 'cas3', 'cas4'] as const) {
    it(`stall at ${point}: the stale worker's later writes are fenced; the run still commits; every stored part matches its manifest hash`, async () => {
      const lines: string[] = []; let broken = 0;
      for (const stall of [125, 200, 290]) for (const mutate of [false, true]) {
        const rt = makeRuntime(); const { bodies, id } = await captured(rt);
        await rt.world.clock.run(rt.world.clock.sleep(20 * 60_000));
        const real = rt.consumer;
        rt.queue.setConsumer(async ({ body, attempt }) => real({ payload: body, retryContext: { retryCount: attempt - 1 } } as any, { cloudId: 'x' }) as any);
        let stalled = false; let casSeen = 0;
        const kv: any = rt.ports.kv; const origSet = kv.set.bind(kv);
        const isManifest = (v: any) => v && Array.isArray(v.chunks) && v.dataset?.datasetId && typeof v.manifestHash === 'string';
        kv.set = async (key: string, value: unknown, o?: unknown) => { if (!stalled && ((point === 'chunk' && String(key).includes(':chunk:')) || (point === 'manifest' && isManifest(value)))) { stalled = true; await rt.world.clock.sleep(stall * 1000); } return origSet(key, value, o); };
        const ent: any = rt.ports.entity; const origCas = ent.replace.bind(ent);
        ent.replace = async (key: string, row: unknown, seq: number, ttl: unknown) => { if (point.startsWith('cas') && !stalled && String(key).startsWith('ft:gov:v1:ejob:') && ++casSeen === Number(point.slice(3))) { stalled = true; await rt.world.clock.sleep(stall * 1000); } return origCas(key, row, seq, ttl); };
        const w1 = deliver(rt, bodies[0]);
        await rt.world.clock.run(rt.world.clock.sleep(125_000));
        if (mutate) { const a = (rt.world.jira as any).current.accounts.find((x: any) => x.active && x.accountType === 'atlassian'); a.active = false; }
        await rt.pump(); await rt.drain();
        const r1 = await w1;
        for (let h = 0; h < 16 && !['COMMITTED', 'FAILED'].includes(String(await jobState(rt, id))); h++) { await rt.world.clock.run(rt.world.clock.sleep(H)); await rt.pump(); await rt.drain(); }
        const raw: any = rt.world.kvs; const manifests: any[] = []; const chunks = new Map<string, unknown>();
        for (const k of raw.rawKeys()) { const v = raw.rawGet(k); if (k.includes(':chunk:')) chunks.set(k, v); else if (isManifest(v)) manifests.push(v); }
        let mismatch = 0; for (const m of manifests) for (const c of m.chunks) { const idx10 = String(c.index).padStart(10, '0'); const ck = [...chunks.keys()].find((k) => k.includes(m.dataset.datasetId) && (k.endsWith(':' + idx10 + ':' + String(c.sha256).slice(0, 8)) || k.endsWith(':' + idx10))); if (!ck || sha256Hex(canonicalJson(chunks.get(ck) as never)) !== c.sha256) mismatch++; }
        const job: any = await rt.store.getJob(id); const st = job?.state; const dupManifests = manifests.length - new Set(manifests.map((m) => m.dataset.datasetId + ':' + m.manifestHash)).size;
        const bad = st !== 'COMMITTED' || mismatch > 0 || dupManifests > 0 || !stalled; if (bad) broken++;
        lines.push(`point=${point} stall=${stall}s mutate=${mutate} stalled=${stalled} w1=${r1.status} job=${st}/${job?.lastErrorCode ?? '-'} manifests=${manifests.length} hashMismatch=${mismatch} dupManifests=${dupManifests}`);
      }
      console.log('consumer-retry-5-fencing\n' + lines.join('\n'));
      expect(broken, 'timings where the stall point was not reached, the run was lost, or stored parts do not match their hashes').toBe(0);
    }, 300000);
  }
});

describe('worker 1 stalls while storing a part; a second worker starts after the 120 s lease', () => {
  it('sweep stall 120..290 s, with and without a Jira change between: runs, second records, hash mismatches', async () => {
    const lines: string[] = []; let broken = 0;
    for (const stall of [120, 130, 150, 180, 210, 240, 270, 290]) for (const mutate of [false, true]) {
      const rt = makeRuntime(); const { bodies, id } = await captured(rt);
      await rt.world.clock.run(rt.world.clock.sleep(20 * 60_000));
      const real = rt.consumer;
      rt.queue.setConsumer(async ({ body, attempt }) => real({ payload: body, retryContext: { retryCount: attempt - 1 } } as any, { cloudId: 'x' }) as any);
      const kv: any = rt.ports.kv; const origSet = kv.set.bind(kv); let stalled = false;
      kv.set = async (key: string, value: unknown, o?: unknown) => { if (!stalled && String(key).includes(':chunk:')) { stalled = true; await rt.world.clock.sleep(stall * 1000); } return origSet(key, value, o); };
      const w1 = deliver(rt, bodies[0]);
      await rt.world.clock.run(rt.world.clock.sleep(125_000));
      if (mutate) { const a = (rt.world.jira as any).current.accounts.find((x: any) => x.active && x.accountType === 'atlassian'); a.active = false; }
      await rt.pump(); await rt.drain();
      const r1 = await w1;
      for (let h = 0; h < 16 && !['COMMITTED', 'FAILED'].includes(String(await jobState(rt, id))); h++) { await rt.world.clock.run(rt.world.clock.sleep(H)); await rt.pump(); await rt.drain(); }
      const raw: any = rt.world.kvs; const manifests: any[] = []; const chunks = new Map<string, unknown>();
      for (const k of raw.rawKeys()) { const v = raw.rawGet(k); if (k.includes(':chunk:')) chunks.set(k, v); else if (v && Array.isArray(v.chunks) && v.dataset?.datasetId) manifests.push(v); }
      let mismatch = 0; for (const m of manifests) for (const c of m.chunks) { const idx10 = String(c.index).padStart(10, '0'); const ck = [...chunks.keys()].find((k) => k.includes(m.dataset.datasetId) && (k.endsWith(':' + idx10 + ':' + String(c.sha256).slice(0, 8)) || k.endsWith(':' + idx10))); if (!ck || sha256Hex(canonicalJson(chunks.get(ck) as never)) !== c.sha256) mismatch++; }
      const job: any = await rt.store.getJob(id); const st = job?.state;
      const bad = st !== 'COMMITTED' || mismatch > 0; if (bad) broken++;
      lines.push(`stall=${stall}s mutate=${mutate} w1=${r1.status} job=${st}/${job?.lastErrorCode ?? '-'}/attempts=${job?.attempts} manifests=${manifests.length} hashMismatch=${mismatch}`);
    }
    console.log('consumer-retry-5\n' + lines.join('\n'));
    expect(broken, 'timings where the run was lost or stored parts do not match their hashes').toBe(0);
  });
});

describe('MEASURE: checkpoint and chunk sizes at real volume (inputs for the storage design)', () => {
  for (const [name, users, projects] of [['medium', 1000, 300], ['large', 10000, 3000], ['xl', 50000, 10000]] as const) {
    it(`${name}: job record bytes, chunk counts and bytes after a scheduled collection`, async () => {
      const rt = makeRuntime({ sizeClass: name, tenant: customSpec(name, { name: `rt-m-${name}`, users, projects, hiddenFromApp: 0, schemes: 10, shortPageRate: 0 }) });
      await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
      await rt.pump(); await rt.drain();
      for (let h = 0; h < 40; h++) { const ids = rt.jobKeys(); const st = ids.length ? await jobState(rt, ids[0].slice('ft:gov:v1:ejob:'.length)) : null; if (st === 'COMMITTED' || st === 'FAILED' || st === 'PARTIAL') break; await rt.world.clock.run(rt.world.clock.sleep(H)); await rt.pump(); await rt.drain(); }
      const kv: any = rt.world.kvs; const ids = rt.jobKeys(); const id = ids[0]?.slice('ft:gov:v1:ejob:'.length);
      const job: any = id ? await rt.store.getJob(id) : null;
      const chunkKeys = kv.rawKeys().filter((k: string) => k.includes(':chunk:')); const sizes = kv.sizes('ft:gov:v1:chunk:');
      const bytes = Object.values(sizes) as number[];
      console.log(`MEASURE ${name} users=${users} state=${job?.state} jobRecordBytes=${job ? Buffer.byteLength(JSON.stringify(job)) : 'n/a'} chunks=${chunkKeys.length} maxChunkBytes=${Math.max(0, ...bytes)} totalChunkBytes=${bytes.reduce((a, b) => a + b, 0)} datasets=${job?.checkpoint?.datasets ? JSON.stringify(Object.fromEntries(Object.entries(job.checkpoint.datasets).map(([n, d]: any) => [n, d.chunksWritten]))) : 'n/a'}`);
      expect(job).toBeTruthy();
    }, 270_000);
  }
});
