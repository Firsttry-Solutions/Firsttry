/**
 * the storage limit counts 10 KB UNITS, not reads. A run whose pieces total 20 / 40 / 80 MB must still publish (the final check is paced in units, resumable from the store and re-reads nothing it already verified),
 * the platform must never refuse a read, and the committed run must verify. Driven through the real runner (administrator path, projectRoles dataset inflated by group names).
 */
import { describe, it, expect } from 'vitest';
import { makeAcceptance } from '../../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../../support/scale/index.mts';
import { readPublicationState } from '../../../../src/domain/enterprise/publication';
import { latestCommittedRun } from '../../../../src/infra/enterprise/pumpMaintenance';

/** readPublicationState over a store whose reads are spread over minutes: before each read of more than the minute's remaining units the virtual clock moves to the next minute. */
async function presentAcrossMinutes(a: any, runId: string) {
  const world = a.rt.world; const real = a.rt.kv;
  // Item 6, test input: the final check now fits the first minute for a 20 MB run, so it can end late in a minute whose units it used; this reader (a later, separate read by a person) starts counting at a minute start, so the clock moves to the next minute first.
  await world.advance(61_000); let used = 0; let minute = Math.floor(world.clock.now() / 60_000);
  // every read claims the largest size (24 units) BEFORE it is issued, so concurrent reads cannot overshoot the minute
  let gate: Promise<void> = Promise.resolve();
  const spread = { ...real, get: async (k: string) => {
    await (gate = gate.then(async () => { const m = Math.floor(world.clock.now() / 60_000); if (m !== minute) { minute = m; used = 0; } if (used + 24 > 3_600) { await world.advance(61_000); minute = Math.floor(world.clock.now() / 60_000); used = 0; } used += 24; }));
    return real.get(k);
  } };
  return readPublicationState(runId, spread as never);
}

const who = { accountId: 'SYN_admin' };
export async function runInflated(totalMb: number, hooks: { onCall?: (n: number) => void; hit?: number } = {}) {
  const PROJECTS = 600;
  const perProject = (totalMb * 1024 * 1024) / PROJECTS;           // bytes of evidence per project
  // exactly ONE role of each project (the first one asked for) carries the extra actors, so every project's record is about the same size and stays below one piece
  const L = 1000, N = Math.max(1, Math.round(perProject / 520));   // measured: one actor is about 520 bytes in the stored record
  const firstRole = new Map<string, string>();
  const a: any = makeAcceptance({ identity: 'ON', tenant: customSpec('large', { name: `fs-${totalMb}`, users: 60, projects: PROJECTS, hiddenFromApp: 0, schemes: 5, shortPageRate: 0 } as any), sizeClass: 'large' } as never);
  const jira = a.rt.world.jira as any; const orig = jira.asUser.bind(jira);
  jira.asUser = () => { const c = orig(); return { requestJira: async (route: string, ...rest: unknown[]) => {
    const res = await c.requestJira(route, ...rest); if (!/project\/[^/]+\/role\/\d+/.test(String(route)) || res.status !== 200) return res;
    const mm = /project\/([^/]+)\/role\/(\d+)/.exec(String(route)) as RegExpExecArray; if (!firstRole.has(mm[1])) firstRole.set(mm[1], mm[2]); if (firstRole.get(mm[1]) !== mm[2]) return res; hooks.hit = (hooks.hit ?? 0) + 1; const body = await res.json(); body.actors = Array.from({ length: N }, (_, i) => ({ type: 'atlassian-group-role-actor', displayName: 'g', actorGroup: { displayName: `${i}`.padStart(4, '0') + 'é'.repeat(L / 2) } }));
    return { ...res, json: async () => body, text: async () => JSON.stringify(body) };
  } }; };
  let last: any; let calls = 0; const t0 = a.rt.world.clock.now();
  for (let i = 0; i < 4000; i++) {
    last = await a.call('ft_startCollectionJob_v1', { clientRequestId: `fs-${totalMb}-0001`, collectionKind: 'FULL' }, who); calls++; hooks.onCall?.(calls);
    if (last?.data?.job?.terminal) break;
    const resume = last?.data?.job?.resumeAfterMs as number | null | undefined;
    await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 2_000);
  }
  const job: any = await a.rt.store.getJob(last.data.job.jobId); const k = a.rt.world.meter.kvs;
  const raw: any = a.rt.world.kvs; let bytes = 0;
  for (const k of raw.rawKeys() as string[]) if (/^ft:gov:v1:chunk:[^:]+:[0-9]{10}:[0-9a-f]{8}$/.test(k)) bytes += JSON.stringify(raw.rawGet(k)).length;
  const storedMb = Math.round(bytes / 1048576 * 10) / 10;
  // the test's own check of the result reads every piece, so it too is spread over minutes (the platform allows 4,000 units a minute)
  const latest = await latestCommittedRun(a.rt.kv as never);
  const st = latest ? await presentAcrossMinutes(a, latest.runId) : null;
  const hours = Math.round(((a.rt.world.clock.now() - t0) / 3_600_000) * 10) / 10;
  return { a, job, k, st, hours, N, storedMb, state: job.state, ds: job.checkpoint.datasets.projectRoles };
}
describe('final save in units (real runner)', () => {
  // 80 MB cannot be COLLECTED through the real runner within the provisional job limits (the collection itself, 3,000 Jira points an hour, takes longer than the job's no-progress limit); its final save is proven at the executor level in finalCheckStepsR7.test.ts
  for (const mb of [20, 40]) it(`${mb} MB of stored pieces through the real runner: published, verifies, no refused read`, async () => {
    const hk: any = {}; const r = await runInflated(mb, hk);
    console.log('R7_FINALSAVE', JSON.stringify({ mb, state: r.state, reason: r.job.terminalReason, err: r.job.lastErrorCode, hours: r.hours, refusedReads: r.k.refusedReads, peakUnits: r.k.peakReadUnitsPerMinute, waits: r.job.waits, batches: r.job.checkpoint.counters.batches, kvPauses: r.a.rt.audit.filter((e: any) => e.reasonCode === 'KV_READ_BUDGET').length, quotaWaits: r.a.rt.audit.filter((e: any) => e.kind === 'JOB_WAIT_QUOTA').length, dsStatus: Object.fromEntries(Object.entries(r.job.checkpoint.datasets).map(([k, v]: any) => [k, v.status + '/' + v.recordsCollected + '/' + (v.failureCode ?? '')])), roleCalls: hk.hit, pieces: r.ds.chunksWritten, storedMb: r.storedMb, N: r.N, readUnits: r.k.readUnits }));
    if (process.env.R7_DEBUG) { const h: Record<string, number> = {}; for (const e of r.a.rt.audit as any[]) { const k = `${e.kind}:${e.reasonCode ?? ''}`; h[k] = (h[k] ?? 0) + 1; } console.log('R7_AUDIT', JSON.stringify(h)); }
    expect(r.ds.status, 'the big dataset itself is sealed').toBe('SEALED'); expect(r.storedMb, 'the pieces really are this big').toBeGreaterThan(mb * 0.9);
    expect(r.state).toBe('COMMITTED'); expect(r.st?.presentable).toBe(true); expect(r.st?.verification).toBe('VERIFIED');
    expect(r.k.refusedReads, 'the platform refused no read').toBe(0); expect(r.k.peakReadUnitsPerMinute).toBeLessThan(4000);
  }, 1_800_000);
});
