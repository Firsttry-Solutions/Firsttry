/**
 * R76d: operating-cost measurement, part 1: the CURRENT FULL PUMP (A, D, H, R, P, P.backfill, V, E, B, C with every switch ON) entered through the SHIPPED scheduled handler, per installation size, per invocation
 * state (not opted in, first opted-in, after evidence, converging, steady idle, daily slot, weekly briefing). EVIDENCE CLASS: LOCAL HARNESS (FakeKvs / FakeJira doubles, virtual time, harness latency constants).
 * NOT hosted: no Forge invocation duration, memory, KVS billing metering or log volume is observed here. Artifact: tests/support/scale/results/operating_cost_pump.json
 * (written only with FT_WRITE_COST=1; otherwise the committed entries are compared with the fresh measurement; wall-clock fields are excluded from the comparison).
 * small and medium run always; large with FT_SCALE_FULL=1 (as capacity_integrated).
 */
import { describe, it, expect, vi } from 'vitest';
const H = vi.hoisted(() => ({ world: null as any, pushes: 0 }));
vi.mock('@forge/kvs', async () => {
  const sc = await import('../../support/scale/index.mts'); const { withEntityQuery } = await import('../../support/runtimeA/entityQuery.mts');
  const m: any = sc.forgeKvsMock(() => H.world); const lazy = new Proxy({}, { get: (_t, p) => (withEntityQuery(H.world.kvs) as any)[p] });
  const WhereConditions = new Proxy(m.WhereConditions, { get: (t: any, p: any) => (p === 'equalTo' ? (v: unknown) => ({ condition: 'EQUAL_TO', values: [v] }) : t[p]) });
  return { ...m, WhereConditions, Sort: { ASC: 'ASC', DESC: 'DESC' }, kvs: lazy, default: lazy };
});
vi.mock('@forge/events', () => ({ Queue: class { async push(e: unknown[]) { H.pushes += e.length; return { jobId: 'job-1' }; } }, InvocationError: class extends Error {}, InvocationErrorCode: { FUNCTION_RETRY_REQUEST: 'FUNCTION_RETRY_REQUEST' } }));
vi.mock('@forge/api', async () => (await import('../../support/scale/index.mts')).forgeApiMock(() => H.world));
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeAcceptance, LICENSE } from '../../support/runtime/acceptanceWorld.mts';
import { probe, withoutWall, type Delta } from '../../support/scale/costMeter.mts';
import { handler } from '../../../src/enterprise/scheduled';
import { isTerminalState } from '../../../src/domain/enterprise/collection/jobModel';

vi.setConfig({ testTimeout: 900_000, hookTimeout: 900_000 });
const CLOUD = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'; const HOUR = 3_600_000; const DAY = 24 * HOUR; const who = { accountId: 'SYN_admin' };
const FULL = process.env.FT_SCALE_FULL === '1'; const WRITE = process.env.FT_WRITE_COST === '1';
const ARTIFACT = join(__dirname, '../../support/scale/results/operating_cost_pump.json');
type Cls = 'small' | 'medium' | 'large';
const CLASSES: Cls[] = ['small', 'medium', 'large'];

type Out = { outcome: string; maintenance?: Array<{ step: string; status: string; detail: string }> };
async function pump(a: any, license: unknown = LICENSE.active): Promise<{ out: Out; d: Delta; virtualMs: number; steps: string[] }> {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(a.rt.world.clock.now());
  const done = probe(a.rt.world);
  try {
    const r: any = await a.rt.world.runAsync(() => (handler as any)({}, { cloudId: CLOUD, license }), { limitMs: 55_000 });
    if (r.value === undefined) throw new Error(`pump ${r.status}: ${r.error?.message ?? JSON.stringify(r.error)}`);
    const out = r.value as Out;
    return { out, d: done(), virtualMs: r.elapsedMs, steps: (out.maintenance ?? []).filter((m) => m.status !== 'SKIPPED' && m.status !== 'NOT_APPLICABLE').map((m) => `${m.step}:${m.status}`) };
  } finally { vi.useRealTimers(); }
}
const row = (p: { out: Out; d: Delta; virtualMs: number; steps: string[] }) => ({ outcome: p.out.outcome, activeSteps: p.steps, virtualInvocationMs: p.virtualMs, ...p.d });

/** Administrator-started SHALLOW job continued by repeated UI calls (the 04_capacity admin path) until terminal. Totals over all invocations. */
async function collect(a: any, req: string) {
  const done = probe(a.rt.world); const h0 = a.rt.world.runner.history.length; let calls = 0; let last: any = null;
  while (calls++ < 700) {
    last = await a.call('ft_startCollectionJob_v1', { clientRequestId: req, collectionKind: 'SHALLOW' }, who);
    if (last?.data?.job?.terminal) break;
    const resume = last?.data?.job?.resumeAfterMs as number | null | undefined;
    await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 60_000);
  }
  const inv = a.rt.world.runner.history.slice(h0).map((h: any) => h.elapsedMs as number);
  return { state: last?.data?.job?.state ?? 'UNKNOWN', resolverCalls: calls, invocations: inv.length, longestInvocationVirtualMs: Math.max(0, ...inv), ...done() };
}

async function measure(cls: Cls) {
  const a = makeAcceptance({ identity: 'ON', tenant: cls, sizeClass: cls } as never); H.world = a.rt.world;
  const r: Record<string, unknown> = {};
  r.pumpNotOptedInFirst = row(await pump(a));
  await a.rt.world.advance(HOUR); r.pumpNotOptedInSteady = row(await pump(a));
  await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true }, who);
  await a.rt.world.advance(HOUR); r.pumpOptedInFirstNoEvidence = row(await pump(a));
  r.collection1 = await collect(a, `cost-collect-${cls}-0001`);
  const afterRuns: unknown[] = [];
  for (let i = 1; i <= 6; i++) { await a.rt.world.advance(HOUR); afterRuns.push(row(await pump(a))); }
  r.pumpsAfterFirstEvidence = afterRuns;                       // 1 = first run on new evidence ... 6 = steady
  await a.rt.world.advance(HOUR); r.pumpIdleSteady = row(await pump(a));
  // 25 h later: the daily maintenance (retention sweep) is due; the scheduled collection itself (slot, queue consumer) is measured by capacity_integrated.json, then a second collection (evidence comparison against run 1)
  await a.rt.world.advance(25 * HOUR); r.pumpDailyDueAfter25h = row(await pump(a));
  r.collection2 = await collect(a, `cost-collect-${cls}-0002`);
  const after2: unknown[] = [];
  for (let i = 1; i <= 4; i++) { await a.rt.world.advance(HOUR); after2.push(row(await pump(a))); }
  r.pumpsAfterSecondEvidence = after2;
  await a.rt.world.advance(8 * DAY); r.pumpWeeklyBriefingDue = row(await pump(a));
  await a.rt.world.advance(HOUR); r.pumpAfterBriefing = row(await pump(a));
  // storage footprint of the governance and legacy namespaces at the end
  const w = a.rt.world; const bytesOf = (p: string) => w.kvs.rawKeys(p).reduce((s: number, k: string) => s + Buffer.byteLength(JSON.stringify(w.kvs.rawGet(k)), 'utf8'), 0);
  const ent = ((w.kvs as any).entities as Map<string, Map<string, unknown>>);
  const entityBytes = [...ent.values()].reduce((s, m) => s + [...m.values()].reduce((t, v) => t + Buffer.byteLength(JSON.stringify(v), 'utf8'), 0), 0);
  r.footprintAfterTwoRuns = { govKeys: w.kvs.rawKeys('ft:gov:v1:').length, govBytes: bytesOf('ft:gov:v1:'), snapshotKeys: w.kvs.rawKeys('ft:snapshot:').length, entityBytes };
  return r;
}

describe('R76d full-pump operating-cost measurement (LOCAL HARNESS)', () => {
  const results: Record<string, unknown> = {};
  for (const cls of CLASSES) {
    ((FULL || cls !== 'large') ? it : it.skip)(`${cls}: pump invocation distribution through the shipped handler, collection and weekly briefing`, async () => {
      const r: any = await measure(cls); results[cls] = r;
      expect(r.collection1.state).toBe('COMMITTED'); expect(r.collection2.state).toBe('COMMITTED');
      expect(r.pumpNotOptedInSteady.kvsWrites).toBe(0); expect(r.pumpNotOptedInSteady.jiraCalls).toBe(0);
      for (const k of ['pumpNotOptedInFirst', 'pumpNotOptedInSteady', 'pumpIdleSteady', 'pumpWeeklyBriefingDue']) expect(r[k].virtualInvocationMs, k).toBeLessThanOrEqual(55_000);
      expect(r.pumpIdleSteady.jiraCalls).toBe(0);
    });
  }
  it('the committed artifact equals the fresh measurement (wall-clock fields excluded); FT_WRITE_COST=1 rewrites the entries that ran', () => {
    const stored = existsSync(ARTIFACT) ? JSON.parse(readFileSync(ARTIFACT, 'utf8')) : { classes: {} };
    const fresh = withoutWall(results);
    if (WRITE) { writeFileSync(ARTIFACT, JSON.stringify({ evidenceClass: 'LOCAL_HARNESS', note: 'FakeKvs/FakeJira, virtual time; not hosted; wall-clock fields excluded from comparison and stored for information only', classes: { ...stored.classes, ...JSON.parse(JSON.stringify(results)) } }, null, 1) + '\n'); return; }
    for (const c of Object.keys(fresh)) expect(fresh[c], `class ${c}`).toEqual(withoutWall(stored.classes[c]));
  });
});
