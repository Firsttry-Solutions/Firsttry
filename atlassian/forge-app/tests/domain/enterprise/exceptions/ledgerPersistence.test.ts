/**
 * D. Bounded persistence of the governance-by-exception ledger, tested THROUGH the scale-harness FakeKvs (value limit 240 KiB enforced, create-only writes, rate model,
 * write numbering, kill and failure injection), never only in memory.
 */
import { describe, it, expect } from 'vitest';
import { MAX_LEDGER_ENTRIES, buildExceptionsView, applyObservation, emptyLedger } from '../../../../src/domain/enterprise/exceptions';
import {
  evaluateAndPersist, ledgerStatus, readExceptionsView, readFullLedger, readLatestCandidates, readLatestOutputs, recordDeliveryEvent, collectGarbage, bucketOf, BUCKET_BYTE_BUDGET, BUCKET_COUNT,
  DEFAULT_PERSIST_POLICY,
} from '../../../../src/domain/enterprise/exceptions/ledgerStore';
import { KVS_VALUE_BUDGET_BYTES } from '../../../../src/domain/enterprise/valueBudget';
import { loadHumanEscalations, recordHumanEscalation } from '../../../../src/domain/enterprise/exceptions/escalation';
import { buildEnterpriseRuntime, previewEnterprise, deleteEnterpriseStep } from '../../../../src/infra/enterprise/deletionWiring';
import { kvsModuleOf } from '../../../support/scale/index.mts';
import { mkWorld, kvOf, depsOf, drive, gen, observation, keyOf, PREFIX } from './persistFixtures.mts';
import { ADMIN, CTX, F, KEY, POLICY, T, obs } from './hardeningFixtures.mts';

const stats = (a: number[]) => ({ count: a.length, max: Math.max(0, ...a), avg: a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : 0, total: a.reduce((x, y) => x + y, 0) });
const sizesBy = (w: ReturnType<typeof mkWorld>) => { const s = w.kvs.sizes(PREFIX); const by = (re: RegExp) => Object.entries(s).filter(([k]) => re.test(k)).map(([, v]) => v); return { buckets: stats(by(/:b:/)), outputs: stats(by(/:o:/)), manifest: stats(by(/:man:/)), head: stats(by(/:head$/)) }; };
const record = (label: string, o: unknown): void => { process.stdout.write(`EXL_MEASURE ${label} ${JSON.stringify(o)}\n`); };
const call = async <T>(w: ReturnType<typeof mkWorld>, fn: () => Promise<T>): Promise<T> => { const r = await w.runAsync(fn, { limitMs: 600_000 }); if (r.status !== 'COMPLETED') throw new Error(`${r.status}: ${(r.error as Error)?.message}`); return r.value as T; };

describe('D1. measured sizes: the ledger and the latest outputs are not one record', () => {
  it.each([1_000, 10_000, 20_000])('%i findings in one observation: every value is far below the 240 KiB platform limit, in separate keys', async (n) => {
    const w = mkWorld(), deps = depsOf(w);
    const t0 = Date.now(); const { results, last } = await drive(w, deps, observation('run1', 1, gen(n)));
    expect(last.status).toBe('COMMITTED'); expect(results.every(r => r.bucketsProcessed <= DEFAULT_PERSIST_POLICY.maxBucketsPerInvocation)).toBe(true);
    const sz = sizesBy(w), largest = w.meter.kvs.largestValueBytes;
    expect(largest).toBeLessThan(BUCKET_BYTE_BUDGET); expect(BUCKET_BYTE_BUDGET).toBeLessThanOrEqual(200 * 1024); expect(BUCKET_BYTE_BUDGET).toBeLessThan(KVS_VALUE_BUDGET_BYTES);
    expect(sz.buckets.max).toBeLessThan(BUCKET_BYTE_BUDGET); expect(sz.outputs.max).toBeLessThan(BUCKET_BYTE_BUDGET); expect(sz.manifest.max).toBeLessThan(BUCKET_BYTE_BUDGET / 2);
    expect(w.kvs.rawKeys(`${PREFIX}b:`).length).toBeGreaterThan(0); expect(w.kvs.rawKeys(`${PREFIX}o:`).length).toBeGreaterThan(0);
    expect(w.kvs.rawKeys(`${PREFIX}b:`).some(k => k.startsWith(`${PREFIX}o:`))).toBe(false);      // distinct key spaces
    const full = await call(w, () => readFullLedger(deps.kv)); expect(Object.keys(full!.entries)).toHaveLength(n);
    record(`observation_${n}`, { invocations: results.length, writes: w.meter.kvs.writes, reads: w.meter.kvs.reads, wallMs: Date.now() - t0, largestValueBytes: largest, ...sz, bytesPerEntry: Math.round(sz.buckets.total / n) });
  }, 120_000);

  it('50,000 accumulated entries (20,000 + 20,000 + 10,000 distinct findings kept as NOT_EVALUATED): bucket sizes stay under budget; the 50,001st is refused, nothing half-written', async () => {
    const w = mkWorld(), deps = depsOf(w), none = { evaluatedScopes: [] as string[] };
    expect((await drive(w, deps, observation('a1', 1, gen(20_000, 0), none))).last.status).toBe('COMMITTED');
    expect((await drive(w, deps, observation('a2', 2, gen(20_000, 20_000), none))).last.status).toBe('COMMITTED');
    expect((await drive(w, deps, observation('a3', 3, gen(10_000, 40_000), none))).last.status).toBe('COMMITTED');
    const st = await call(w, () => ledgerStatus(deps.kv)); expect(st.entryCount).toBe(MAX_LEDGER_ENTRIES); expect(st.version).toBe(3);
    const before = { keys: w.kvs.rawKeys(PREFIX).length, bytes: w.kvs.totalBytes(PREFIX) };
    for (let i = 0; i < 12; i++) { await call(w, () => collectGarbage(deps.kv)); await w.advance(61_000); }     // the pump's idle sweeps: bounded cleanup of the superseded runs, one per minute window
    const sz = sizesBy(w); expect(sz.manifest.count).toBe(1); expect(sz.buckets.count).toBeLessThanOrEqual(BUCKET_COUNT); expect(w.kvs.rawKeys(PREFIX).length).toBeLessThan(before.keys);
    expect(sz.buckets.max).toBeLessThan(BUCKET_BYTE_BUDGET); expect(sz.buckets.max).toBeLessThan(0.8 * BUCKET_BYTE_BUDGET);   // measured headroom, not just under the limit
    expect(w.meter.kvs.largestValueBytes).toBeLessThan(BUCKET_BYTE_BUDGET);
    await w.advance(61_000);                                                                    // a full read is 2,600+ read units of the 4,000 per minute
    const full = await call(w, () => readFullLedger(deps.kv)); expect(Object.keys(full!.entries)).toHaveLength(50_000);
    const over = await drive(w, deps, observation('a4', 4, gen(1, 50_000), none));
    expect(over.last.status).toBe('CAPACITY_EXCEEDED'); expect(over.last.reasons).toContain('LEDGER_ENTRY_LIMIT');
    expect((await call(w, () => ledgerStatus(deps.kv))).version).toBe(3);                      // the refused run committed nothing
    record('accumulated_50000', { beforeCleanup: before, afterCleanup: { keys: w.kvs.rawKeys(PREFIX).length, bytes: w.kvs.totalBytes(PREFIX) }, ...sz, largestValueBytes: w.meter.kvs.largestValueBytes, buckets: sz.buckets, bucketCount: BUCKET_COUNT, bytesPerEntry: Math.round(sz.buckets.total / 50_000) });
  }, 300_000);

  it('a bucket that would exceed its budget is refused (CAPACITY_EXCEEDED), not truncated, and commits nothing', async () => {
    const w = mkWorld(), deps = depsOf(w, { policy: { bucketByteBudget: 400 } });
    const r = await drive(w, deps, observation('run1', 1, gen(50)));
    expect(r.last.status).toBe('CAPACITY_EXCEEDED'); expect(r.last.reasons[0]).toMatch(/^BUCKET_OVERFLOW:/);
    expect((await call(w, () => ledgerStatus(deps.kv))).version).toBe(0); expect(w.kvs.rawKeys(`${PREFIX}man:`)).toEqual([]);
  });
});

describe('D2. resumable, idempotent and atomic: kill or fail after EVERY write', () => {
  const N = 40;
  const base = async () => { const w = mkWorld(), deps = depsOf(w); expect((await drive(w, deps, observation('r0', 1, gen(N)))).last.status).toBe('COMMITTED'); return { w, deps }; };
  const second = () => observation('r1', 2, [...gen(N, 0, () => ({ severity: 'LOW' })), ...gen(5, 1000, () => ({ severity: 'CRITICAL' }))]);   // 5 new critical (escalation candidates) + unchanged rest
  const refKeys = (w: ReturnType<typeof mkWorld>) => { const head = w.kvs.rawGet<{ version: number }>(`${PREFIX}head`)!; return { head, keys: w.kvs.rawKeys(PREFIX) }; };

  it('every kill point leaves either the old ledger or a complete new one; the same run resumes to the SAME ledger and candidates, with no duplicates and no orphans', async () => {
    const ref = await base(); const w0 = ref.w.meter.kvs.writes;
    const refRun = await drive(ref.w, ref.deps, second()); expect(refRun.last.status).toBe('COMMITTED');
    await call(ref.w, async () => { for (let i = 0; i < 5; i++) await collectGarbage(ref.deps.kv); });
    const total = ref.w.meter.kvs.writes - w0; expect(total).toBeGreaterThan(40);
    const refLedger = await call(ref.w, () => readFullLedger(ref.deps.kv)), refCands = (await call(ref.w, () => readLatestCandidates(ref.deps.kv))).map(c => c.id).sort();
    const refEntries = JSON.stringify(Object.values(refLedger!.entries).sort((a, b) => (a.identityKey < b.identityKey ? -1 : 1)));
    expect(refCands.length).toBeGreaterThan(0);
    const outcomes: Record<string, number> = {};
    for (let k = 1; k <= total; k++) {
      const { w, deps } = await base(); const before = w.meter.kvs.writes;
      w.faults.killAfterWrite(before + k);
      const killed = await w.runAsync(() => evaluateAndPersist(deps, second()), { limitMs: 600_000 });
      const fired = w.faults.unfired().length === 0; w.faults.clear();
      const mid = await call(w, () => ledgerStatus(deps.kv));
      if (fired) { expect(killed.status, `kill ${k}`).toBe('KILLED_FAULT'); expect([1, 2], `kill ${k}: version after kill`).toContain(mid.version); }   // never a version in between
      outcomes[`${killed.status}->v${mid.version}`] = (outcomes[`${killed.status}->v${mid.version}`] ?? 0) + 1;
      // the half-written state is never visible as the committed ledger
      if (mid.version === 1) { const l = await call(w, () => readFullLedger(deps.kv)); expect(l!.lastRunId, `kill ${k}`).toBe('r0'); }
      const resumed = await drive(w, deps, second());
      expect(['COMMITTED', 'IDEMPOTENT_REPLAY'], `kill ${k}`).toContain(resumed.last.status);
      await call(w, async () => { for (let i = 0; i < 5; i++) await collectGarbage(deps.kv); });
      const ledger = await call(w, () => readFullLedger(deps.kv));
      expect(JSON.stringify(Object.values(ledger!.entries).sort((a, b) => (a.identityKey < b.identityKey ? -1 : 1))), `kill ${k}: same ledger`).toBe(refEntries);
      const cands = (await call(w, () => readLatestCandidates(deps.kv))).map(c => c.id).sort();
      expect(cands, `kill ${k}: same candidates, none twice`).toEqual(refCands); expect(new Set(cands).size).toBe(cands.length);
      expect(refKeys(w).keys.length, `kill ${k}: no orphan keys`).toBe(refKeys(ref.w).keys.length);
      expect((await call(w, () => ledgerStatus(deps.kv))).version).toBe(2);
    }
    expect(Object.keys(outcomes).length).toBeGreaterThan(1);
    record('kill_sweep', { writesInCommit: total, killPoints: total, outcomes });
  }, 600_000);

  it('a transient write failure (not a kill) at sampled points leaves the ledger untouched and the retry completes', async () => {
    const ref = await base(); const w0 = ref.w.meter.kvs.writes; await drive(ref.w, ref.deps, second()); const total = ref.w.meter.kvs.writes - w0;
    for (let k = 1; k <= total; k += 7) {
      const { w, deps } = await base(); w.faults.failWrite(w.meter.kvs.writes + k, { when: 'before' });
      const out = await w.runAsync(() => evaluateAndPersist(deps, second()), { limitMs: 600_000 }); w.faults.clear();
      expect(['THREW', 'COMPLETED'], `fail ${k}`).toContain(out.status);
      expect((await call(w, () => ledgerStatus(deps.kv))).version, `fail ${k}`).toBeLessThanOrEqual(2);
      const resumed = await drive(w, deps, second()); expect(['COMMITTED', 'IDEMPOTENT_REPLAY']).toContain(resumed.last.status);
      expect((await call(w, () => readFullLedger(deps.kv)))!.lastRunId).toBe('r1');
    }
  }, 300_000);

  it('a duplicate delivery of the same run is an idempotent replay: no write at all, the stored candidates come back', async () => {
    const { w, deps } = await base(); const first = await drive(w, deps, second()); const w1 = w.meter.kvs.writes;
    const again = await drive(w, deps, second());
    expect(again.last.status).toBe('IDEMPOTENT_REPLAY'); expect(w.meter.kvs.writes).toBe(w1);
    expect(again.last.candidates.map(c => c.id).sort()).toEqual((await call(w, () => readLatestCandidates(deps.kv))).map(c => c.id).sort());
    expect(first.last.status).toBe('COMMITTED');
  });

  it('an abandoned uncommitted run (killed, never resumed) does not block a DIFFERENT run, and its orphans are collected', async () => {
    const { w, deps } = await base(); w.faults.killAfterWrite(w.meter.kvs.writes + 30);
    await w.runAsync(() => evaluateAndPersist(deps, second()), { limitMs: 600_000 }); w.faults.clear();
    const other = observation('r1b', 3, [...gen(N, 0, () => ({ severity: 'LOW' }))]);
    expect((await drive(w, deps, other)).last.status).toBe('COMMITTED');
    await call(w, async () => { for (let i = 0; i < 6; i++) await collectGarbage(deps.kv); });
    const head = w.kvs.rawGet<{ version: number }>(`${PREFIX}head`)!; const man = w.kvs.rawGet<{ buckets: Record<string, unknown>; outputs: Record<string, { pages: number }> }>(`${PREFIX}man:${String(head.version).padStart(10, '0')}`)!;
    const referenced = Object.keys(man.buckets).length + Object.values(man.outputs).reduce((n, o) => n + o.pages, 0);
    expect(w.kvs.rawKeys(`${PREFIX}b:`).length + w.kvs.rawKeys(`${PREFIX}o:`).length).toBeLessThanOrEqual(referenced + 80);   // the abandoned run's orphans are bounded-collected
  });

  it('the fence is consulted before every write: a lost lease stops the run with nothing committed', async () => {
    const w = mkWorld(); const deps = depsOf(w, { fence: { token: 1, check: async () => false } });
    const r = await drive(w, deps, observation('run1', 1, gen(10)));
    expect(r.last.status).toBe('FENCE_LOST'); expect(w.kvs.rawKeys(PREFIX)).toEqual([]);
  });
});

describe('D3. concurrent writers: optimistic concurrency per ledger version', () => {
  it('two different runs racing from the same version: exactly one commits, the other is told CONCURRENT_UPDATE and succeeds on retry; the ledger is the serial result', async () => {
    const w = mkWorld(), deps = depsOf(w); await drive(w, deps, observation('r0', 1, gen(30)));
    const A = observation('rA', 2, gen(30, 0, () => ({ exposure: 4 }))), B = observation('rB', 2, gen(30, 0, () => ({ exposure: 2 })));
    const out = await w.clock.run(() => Promise.all([w.runAsync(() => evaluateAndPersist(deps, A), { limitMs: 600_000 }), w.runAsync(() => evaluateAndPersist(deps, B), { limitMs: 600_000 })]));
    const statuses = out.map(o => (o.value as { status: string }).status).sort();
    expect(statuses.filter(s => s === 'COMMITTED')).toHaveLength(1); expect(statuses.filter(s => s === 'CONCURRENT_UPDATE' || s === 'IN_PROGRESS')).toHaveLength(1);
    expect((await call(w, () => ledgerStatus(deps.kv))).version).toBe(2);
    const loser = out.find(o => (o.value as { status: string }).status !== 'COMMITTED')!; const loserObs = (loser.value as { runId: string }).runId === 'rA' ? A : B;
    expect((await drive(w, deps, loserObs)).last.status).toBe('COMMITTED');
    const st = await call(w, () => ledgerStatus(deps.kv)); expect(st.version).toBe(3);
    const full = await call(w, () => readFullLedger(deps.kv)); expect(Object.keys(full!.entries)).toHaveLength(30); expect(full!.lastRunId).toBe(loserObs.runId);
  }, 120_000);

  it('two invocations of the SAME run (duplicate queue delivery) converge on one commit with no duplicate candidates', async () => {
    const w = mkWorld(), deps = depsOf(w); await drive(w, deps, observation('r0', 1, gen(30)));
    const o = observation('rS', 2, [...gen(30), ...gen(3, 500, () => ({ severity: 'CRITICAL' }))]);
    await w.clock.run(() => Promise.all([w.runAsync(() => evaluateAndPersist(deps, o), { limitMs: 600_000 }), w.runAsync(() => evaluateAndPersist(deps, o), { limitMs: 600_000 })]));
    await drive(w, deps, o);
    expect((await call(w, () => ledgerStatus(deps.kv))).version).toBe(2);
    const c = (await call(w, () => readLatestCandidates(deps.kv))).map(x => x.id); expect(new Set(c).size).toBe(c.length); expect(c.length).toBe(3);
  }, 120_000);
});

describe('D4. read and write cost per pump invocation (IDLE_PUMP_BUDGET)', () => {
  it('idle: asking whether a run was applied is two small reads and no write; a replay writes nothing', async () => {
    const w = mkWorld(), deps = depsOf(w); await drive(w, deps, observation('r0', 1, gen(2000)));
    const r0 = w.meter.kvs.reads, b0 = w.meter.kvs.bytesRead, w0 = w.meter.kvs.writes;
    const st = await call(w, () => ledgerStatus(deps.kv));
    expect(st).toMatchObject({ version: 1, runId: 'r0', entryCount: 2000 });
    const idle = { reads: w.meter.kvs.reads - r0, bytesRead: w.meter.kvs.bytesRead - b0, writes: w.meter.kvs.writes - w0 };
    expect(idle.reads).toBe(2); expect(idle.writes).toBe(0); expect(idle.bytesRead).toBeLessThan(1024);
    record('idle_status', idle);
  });
  it('one evaluation invocation is bounded by maxBucketsPerInvocation; a full 20,000-finding run needs a bounded number of invocations', async () => {
    const w = mkWorld(), deps = depsOf(w); const o = observation('big', 1, gen(20_000));
    const per: Array<{ reads: number; writes: number; bytesRead: number; bytesWritten: number }> = []; let last = '';
    for (let i = 0; i < 12 && last !== 'COMMITTED'; i++) {
      const m = w.meter.kvs, b = { r: m.reads, w: m.writes, br: m.bytesRead, bw: m.bytesWritten };
      const res = await call(w, () => evaluateAndPersist(deps, o)); last = res.status;
      per.push({ reads: m.reads - b.r, writes: m.writes - b.w, bytesRead: m.bytesRead - b.br, bytesWritten: m.bytesWritten - b.bw });
    }
    expect(last).toBe('COMMITTED'); expect(per.length).toBe(Math.ceil(BUCKET_COUNT / DEFAULT_PERSIST_POLICY.maxBucketsPerInvocation));
    const cap = DEFAULT_PERSIST_POLICY.maxBucketsPerInvocation;
    for (const p of per) { expect(p.reads).toBeLessThanOrEqual(cap + 12); expect(p.writes).toBeLessThanOrEqual(2 * cap + 8 + DEFAULT_PERSIST_POLICY.gcDeletesPerInvocation); }
    record('invocation_cost_20000', { invocations: per.length, perInvocation: per });
    // second run over the same findings: reads are one bucket per processed bucket plus the garbage check of the previous run
    const o2 = observation('big2', 2, gen(20_000)); const per2: typeof per = []; last = '';
    for (let i = 0; i < 12 && last !== 'COMMITTED'; i++) { const m = w.meter.kvs, b = { r: m.reads, w: m.writes, br: m.bytesRead, bw: m.bytesWritten }; last = (await call(w, () => evaluateAndPersist(deps, o2))).status; per2.push({ reads: m.reads - b.r, writes: m.writes - b.w, bytesRead: m.bytesRead - b.br, bytesWritten: m.bytesWritten - b.bw }); }
    expect(last).toBe('COMMITTED'); for (const p of per2) { expect(p.reads).toBeLessThanOrEqual(cap + 12 + 2 * DEFAULT_PERSIST_POLICY.gcDeletesPerInvocation); }
    record('invocation_cost_20000_second_run', { invocations: per2.length, perInvocation: per2 });
  }, 300_000);
});

describe('D5. retention of RESOLVED_OBSERVED entries', () => {
  const resolve = async (w: ReturnType<typeof mkWorld>, deps: ReturnType<typeof depsOf>, n: number) => {
    expect((await drive(w, deps, observation('r1', 1, gen(n)))).last.status).toBe('COMMITTED');
    const keys = gen(n).map(keyOf); expect((await drive(w, deps, observation('r2', 2, [], { evaluatedScopes: keys }))).last.status).toBe('COMMITTED');
    return keys;
  };
  it('resolved entries are kept inside the retention window, pruned after it (policy parameter, default 90 days), and a pruned finding that returns is NEW', async () => {
    expect(DEFAULT_PERSIST_POLICY.resolvedRetentionDays).toBe(90);
    const w = mkWorld(), deps = depsOf(w); const keys = await resolve(w, deps, 30);
    expect((await call(w, () => readExceptionsView(deps.kv)))!.quiet.resolvedObserved).toBe(30);
    // inside the window: nothing to read or rewrite for resolved-only buckets
    const bucketKeys = w.kvs.rawKeys(`${PREFIX}b:`); let bucketReads = 0;
    const counting = { ...deps, kv: { ...deps.kv, get: async (k: string) => { if (k.includes(':b:')) bucketReads++; return deps.kv.get(k); } } };
    expect((await drive(w, counting, observation('r3', 30, []))).last.status).toBe('COMMITTED');
    expect((await call(w, () => ledgerStatus(deps.kv))).entryCount).toBe(30); expect(w.kvs.rawKeys(`${PREFIX}b:`)).toEqual(bucketKeys);   // no bucket was rewritten (the same immutable keys)
    expect(bucketReads).toBe(0);                                                                                                         // and none was read
    // past the window
    const late = observation('r4', 1, []); const lateObs = { ...late, observedAtUtc: '2027-03-15T10:00:00.000Z', evidence: { ...late.evidence, collectedAtUtc: '2027-03-15T09:00:00.000Z' } };
    expect((await drive(w, deps, lateObs)).last.status).toBe('COMMITTED');
    expect((await call(w, () => ledgerStatus(deps.kv))).entryCount).toBe(0);
    const man = w.kvs.rawGet<{ prunedResolved: number }>(`${PREFIX}man:${String(4).padStart(10, '0')}`); expect(man!.prunedResolved).toBe(30);
    const back = { ...observation('r5', 1, gen(1)), observedAtUtc: '2027-03-16T10:00:00.000Z', evidence: { ...late.evidence, collectedAtUtc: '2027-03-16T09:00:00.000Z' } };
    expect((await drive(w, deps, back)).last.status).toBe('COMMITTED');
    expect((await call(w, () => readFullLedger(deps.kv)))!.entries[keys[0]].state).toBe('NEW');
  });
  it('the retention window is a parameter: a short one prunes sooner', async () => {
    const w = mkWorld(), deps = depsOf(w, { policy: { resolvedRetentionDays: 5 } }); await resolve(w, deps, 20);
    expect((await drive(w, deps, observation('r3', 20, []))).last.status).toBe('COMMITTED'); expect((await call(w, () => ledgerStatus(deps.kv))).entryCount).toBe(0);
  });
  it('open findings are never pruned, whatever their age', async () => {
    const w = mkWorld(), deps = depsOf(w); await drive(w, deps, observation('r1', 1, gen(20)));
    const late = observation('r9', 1, gen(20)); await drive(w, deps, { ...late, observedAtUtc: '2027-06-01T10:00:00.000Z', evidence: { ...late.evidence, collectedAtUtc: '2027-06-01T09:00:00.000Z' } });
    expect((await call(w, () => ledgerStatus(deps.kv))).entryCount).toBe(20);
  });
});

describe('D6. deletion: the existing delete-all tool removes the whole family and proves it', () => {
  it('previewEnterprise sees the ledger keys; deleteEnterpriseStep removes every exl key, including buckets, manifests, outputs, policy and human escalation records', async () => {
    const w = mkWorld(), deps = depsOf(w);
    await drive(w, deps, observation('r1', 1, [...gen(60), ...gen(3, 900, () => ({ severity: 'CRITICAL' }))]));
    await call(w, async () => { await recordHumanEscalation(deps.kv, POLICY(), { identityKey: KEY, escalatedBy: ADMIN, clientRequestId: 'req-00000001', reasonCode: 'OWNER_REQUEST', atUtc: T(2) }); });
    const { saveEscalationPolicy } = await import('../../../../src/domain/enterprise/exceptions/escalation'); await call(w, () => saveEscalationPolicy(deps.kv, POLICY()));
    expect(w.kvs.rawKeys(PREFIX).length).toBeGreaterThan(100);
    const m = kvsModuleOf(() => w.kvs);
    const rt = buildEnterpriseRuntime({ kvs: m.kvs, WhereConditions: m.WhereConditions, MetadataField: m.MetadataField, Filter: m.Filter as never, FilterConditions: m.FilterConditions as never });
    const prev = await call(w, () => previewEnterprise(rt)); expect(prev).not.toBeNull(); expect(prev!.keyCount).toBeGreaterThan(100);
    let done = false;
    for (let i = 0; i < 200 && !done; i++) { const s = await call(w, () => deleteEnterpriseStep(rt, prev!.auth, { maxKeys: 100 })); done = s.done; }
    expect(done).toBe(true); expect(w.kvs.rawKeys(PREFIX)).toEqual([]);
  }, 120_000);
});

describe('D7. end to end through storage: escalation, delivery lifecycle, view and policy', () => {
  it('a critical finding yields ONE escalation candidate (with its delivery record GENERATED); later runs yield none; the view still lists it; delivery events persist and never regenerate a candidate', async () => {
    const w = mkWorld(), deps = depsOf(w);
    const crit = (d: number) => observation(`e${d}`, d, [...gen(20), ...gen(1, 5000, () => ({ severity: 'CRITICAL', exposure: 3 }))]);
    const r1 = await drive(w, deps, crit(1)); const esc = r1.last.candidates.filter(c => c.kind === 'ESCALATION'); expect(esc).toHaveLength(1); expect(esc[0].reasons).toEqual(['SEVERITY']);
    const out = await call(w, () => readLatestOutputs(deps.kv)); expect(out.items.find(i => i.candidate.id === esc[0].id)!.delivery.state).toBe('GENERATED');
    const at = (m: number) => new Date(Date.parse(T(1)) + m * 60_000).toISOString();
    expect(await call(w, () => recordDeliveryEvent(deps.kv, esc[0], { type: 'ATTEMPT', atUtc: at(1) }))).toMatchObject({ ok: true });
    expect(await call(w, () => recordDeliveryEvent(deps.kv, esc[0], { type: 'FAILED', atUtc: at(2), failureCode: 'HTTP_500' }))).toMatchObject({ ok: true, record: { state: 'DELIVERY_FAILED', attempts: 1 } });
    expect(await call(w, () => recordDeliveryEvent(deps.kv, esc[0], { type: 'ATTEMPT', atUtc: at(3) }))).toEqual({ ok: false, reason: 'RETRY_BACKOFF' });
    expect(await call(w, () => recordDeliveryEvent(deps.kv, esc[0], { type: 'ATTEMPT', atUtc: at(20) }))).toMatchObject({ ok: true, record: { attempts: 2 } });
    expect(await call(w, () => recordDeliveryEvent(deps.kv, esc[0], { type: 'DELIVERED', atUtc: at(21) }))).toMatchObject({ ok: true, record: { state: 'DELIVERED' } });
    // replay of the run does not reset the delivery state
    expect((await drive(w, deps, crit(1))).last.status).toBe('IDEMPOTENT_REPLAY');
    expect((await call(w, () => readLatestOutputs(deps.kv))).items.find(i => i.candidate.id === esc[0].id)!.delivery.state).toBe('DELIVERED');
    for (let d = 2; d <= 4; d++) {
      const r = await drive(w, deps, crit(d)); expect(r.last.status).toBe('COMMITTED'); expect(r.last.candidates.filter(c => c.kind === 'ESCALATION')).toEqual([]);
      const v = (await call(w, () => readExceptionsView(deps.kv)))!; expect(v.actionable[0]).toMatchObject({ escalation: true, escalationReasons: ['SEVERITY'] });
    }
    const key = esc[0].identityKey; const sup = (await call(w, () => readLatestOutputs(deps.kv))).suppressed.find(s => s.identityKey === key); expect(sup?.reason).toBe('ESCALATION_ALREADY_NOTIFIED');
  }, 120_000);

  it('readExceptionsView (reads only actionable buckets) equals buildExceptionsView over the full ledger, quiet counts included', async () => {
    const w = mkWorld(), deps = depsOf(w);
    await drive(w, deps, observation('r1', 1, [...gen(300), ...gen(6, 2000, () => ({ severity: 'CRITICAL' }))]));
    await drive(w, deps, observation('r2', 2, [...gen(300, 0, (i) => (i % 50 === 3 ? { exposure: 9 } : {})), ...gen(6, 2000, () => ({ severity: 'CRITICAL' }))]));
    const full = (await call(w, () => readFullLedger(deps.kv)))!; const expected = buildExceptionsView(full);
    const r0 = w.meter.kvs.reads; const got = (await call(w, () => readExceptionsView(deps.kv)))!;
    expect(JSON.stringify(got)).toBe(JSON.stringify(expected));
    expect(got.actionable.length).toBeGreaterThan(5);
    record('view_read', { reads: w.meter.kvs.reads - r0, buckets: BUCKET_COUNT, actionable: got.actionable.length });
  }, 120_000);

  it('the persisted result equals the in-memory ledger (same entries and candidates) for the same observations', async () => {
    const w = mkWorld(), deps = depsOf(w); const o1 = observation('r1', 1, gen(200)), o2 = observation('r2', 2, gen(200, 0, (i) => (i % 40 === 0 ? { severity: 'CRITICAL' } : {})));
    await drive(w, deps, o1); const p2 = await drive(w, deps, o2);
    const m1 = applyObservation(emptyLedger(), o1, deps.ctx), m2 = applyObservation(m1.ledger, o2, deps.ctx);
    const persisted = (await call(w, () => readFullLedger(deps.kv)))!;
    for (const [k, e] of Object.entries(m2.ledger.entries)) expect(persisted.entries[k], k).toEqual(e);
    expect(Object.keys(persisted.entries)).toHaveLength(Object.keys(m2.ledger.entries).length);
    const mem = m2.candidates.filter(c => c.identityKey !== '*coverage*').map(c => c.id).sort(); expect((await call(w, () => readLatestCandidates(deps.kv))).map(c => c.id).sort()).toEqual(mem);
    expect(p2.last.status).toBe('COMMITTED');
  });

  it('refusals: client escalation field, invalid policy, clock regression; nothing is written', async () => {
    const w = mkWorld(), deps = depsOf(w);
    expect((await drive(w, deps, observation('x1', 1, [{ ...F(), escalationRequired: true } as never]))).last).toMatchObject({ status: 'INVALID', reasons: ['ESCALATION_FIELD_REFUSED'] });
    expect((await drive(w, { ...deps, ctx: { ...deps.ctx, policy: { ...deps.ctx.policy, escalators: ['bob'] } as never } }, observation('x2', 1, gen(2)))).last.status).toBe('INVALID');
    expect(w.kvs.rawKeys(PREFIX)).toEqual([]);
    await drive(w, deps, observation('x3', 5, gen(5)));
    expect((await drive(w, deps, observation('x4', 4, gen(5)))).last.status).toBe('CLOCK_REGRESSION');
  });

  it('human escalation records loaded from storage escalate through evaluateAndPersist', async () => {
    const w = mkWorld(); const kv = kvOf(w), policy = POLICY();
    await call(w, () => recordHumanEscalation(kv, policy, { identityKey: keyOf(gen(1)[0]), escalatedBy: ADMIN, clientRequestId: 'req-00000007', reasonCode: 'AUDIT_FINDING', atUtc: T(1) }));
    const human = await call(w, () => loadHumanEscalations(kv, policy)); const deps = { kv, ctx: { policy, humanEscalations: human } };
    const r = await drive(w, deps, observation('h1', 2, gen(3)));
    expect(r.last.candidates.filter(c => c.kind === 'ESCALATION').map(c => c.reasons)).toEqual([['HUMAN']]);
  });
});

it('bucketOf is stable and uniform enough: 50,000 identity keys spread over 256 buckets within 35% of the mean (binomial spread: max about +22%)', () => {
  const c = new Map<string, number>(); for (let i = 0; i < 50_000; i++) { const b = bucketOf(`ANYONE_BROWSE:P${i}`); c.set(b, (c.get(b) ?? 0) + 1); }
  expect(c.size).toBe(BUCKET_COUNT); const mean = 50_000 / BUCKET_COUNT; expect(Math.max(...c.values())).toBeLessThan(mean * 1.35); expect(Math.min(...c.values())).toBeGreaterThan(mean * 0.65);
  void CTX; void obs; void kvOf;
});
