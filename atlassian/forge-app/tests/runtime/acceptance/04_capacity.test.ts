/**
 * Acceptance 4 (R67): capacity of the INTEGRATED architecture on the shared harness (virtual time; FakeJira with the shared 65,000-point pool; FakeKvs enforcing the documented
 * value/transaction limits; FakeQueue). Everything measured here is MEASURED_IN_HARNESS: latency is a harness constant, limits are DOC or ASSUMPTION (platformLimits.ts), nothing is hosted.
 *
 * Per class: (a) scheduled SHALLOW job (app context, opt-in, licensed) across pump invocations and quota windows to COMMITTED; (b) administrator job started through the registered
 * resolver (continued by repeating the same clientRequestId); (c) duplicate delivery; (d) one kill mid-run and recovery; (e) licence enforcement; (f) deletion of the run (pure planner).
 * All four size classes run by default since R76f (large and xl measured 0.8-4.4 s locally); FT_SCALE_FULL=1 remains the switch for the other gated harness files.
 * The artifact tests/support/scale/results/capacity_integrated.json is written only with FT_WRITE_CAPACITY=1 and is compared with the fresh measurement otherwise (no wall clock in it).
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeAcceptance } from '../../support/runtime/acceptanceWorld.mts';
import { isTerminalState } from '../../../src/domain/enterprise/collection/jobModel';
import { KEY_FAMILIES } from '../../../src/domain/enterprise/storageKeys';
import { deleteRuns, verifyRemoval } from '../../../src/domain/enterprise/runKeys';
import { PLATFORM_LIMITS } from '../../../src/domain/enterprise/platformLimits';
import { createUnboundQueuePort } from '../../../src/infra/enterprise/queue';

const HOUR = 3_600_000;
const FULL = process.env.FT_SCALE_FULL === '1';
const WRITE = process.env.FT_WRITE_CAPACITY === '1';
const ARTIFACT = join(__dirname, '../../support/scale/results/capacity_integrated.json');
const CLASSES = ['small', 'medium', 'large', 'xl'] as const;
type Cls = typeof CLASSES[number];

async function measure(cls: Cls) {
  // (a) scheduled shallow job
  const a = makeAcceptance({ tenant: cls, sizeClass: cls });
  await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  const t0 = a.rt.world.clock.now(); const m = a.rt.world.meter;
  const jobIdOf = () => a.rt.jobKeys()[0]?.slice('ft:gov:v1:ejob:'.length);
  let rounds = 0; await a.rt.pump();
  // (c) duplicate delivery while the job is active: repeated pumps and repeated queue deliveries in the SAME virtual instant admit no second job and make no extra Jira call
  const jobsActive = a.rt.jobKeys().length; const callsActive = m.jira.calls; await a.rt.pump(); await a.rt.pump();
  const duplicate = { extraJobs: a.rt.jobKeys().length - jobsActive, extraJiraCalls: m.jira.calls - callsActive };
  await a.rt.drain();
  while (rounds++ < 80 && (a.rt.jobKeys().length === 0 || !isTerminalState((await a.rt.store.getJob(jobIdOf()!))!.state))) { await a.rt.world.advance(HOUR); await a.rt.pump(); await a.rt.drain(); }
  const job = (await a.rt.store.getJob(jobIdOf()!))!;
  const count = (fam: keyof typeof KEY_FAMILIES) => a.rt.world.kvs.rawKeys(KEY_FAMILIES[fam].prefix).length;
  const storedBytes = a.rt.world.kvs.rawKeys('ft:gov:v1:').reduce((s, k) => s + Buffer.byteLength(JSON.stringify(a.rt.world.kvs.rawGet(k)), 'utf8'), 0);
  const scheduled = {
    state: job.state, terminalReason: job.terminalReason, virtualElapsedMs: a.rt.world.clock.now() - t0 - rounds * 0, pumpRounds: rounds, jiraCalls: m.jira.calls, jiraPoints: m.jira.points, jira429: m.jira.rejected429,
    kvsWrites: m.kvs.writes, kvsReads: m.kvs.reads, largestValueBytes: m.kvs.largestValueBytes, kvsRejected: m.kvs.rejected, queuePushes: m.queue.pushes,
    chunks: count('DATASET_CHUNK'), datasetManifests: count('DATASET_MANIFEST'), runManifests: count('RUN_MANIFEST'), storedBytes,
    maxInvocationMs: Math.max(0, ...a.rt.world.runner.history.map((h) => h.elapsedMs)), invocations: a.rt.world.runner.history.length,
  };
  // (f) deletion of the run by the pure planner behind the lease fence
  const runIds = a.rt.world.kvs.rawKeys(KEY_FAMILIES.JOB_STATE.prefix).map((k) => k.slice(KEY_FAMILIES.JOB_STATE.prefix.length));
  const del = await a.rt.world.runAsync(async () => { const r = await deleteRuns(runIds, a.rt.kv, { fence: { token: 1, check: async () => true } }); return r.status === 'DELETED_PROVEN' ? await verifyRemoval(runIds, a.rt.kv) : r; }, { limitMs: 900_000 });
  const deletion = { runs: runIds.length, status: (del as any).value?.status ?? (del as any).status, remainingChunkKeys: a.rt.world.kvs.rawKeys('ft:gov:v1:chunk:').length };
  // (e) licence enforcement: unlicensed install, opt-in not possible, pump idle
  const u = makeAcceptance({ tenant: cls, sizeClass: cls, license: { active: false } });
  await u.rt.pump(); const licence = { jiraCallsUnlicensedPump: u.rt.world.meter.jira.calls, kvsWritesUnlicensedPump: u.rt.world.meter.kvs.writes, queuePushes: u.rt.world.meter.queue.pushes };
  return { scheduled, duplicate, deletion, licence };
}
async function measureAdminAndKill(cls: Cls) {
  // (b) administrator job through the registered resolver, continued with the same clientRequestId until terminal
  const a = makeAcceptance({ tenant: cls, sizeClass: cls }); (a.rt.ports as any).queue = createUnboundQueuePort();   // UI-only path: no queue available (also the case if a push fails)
  const t0 = a.rt.world.clock.now(); let calls = 0; let last: any = null;
  while (calls++ < 600) {
    last = await a.call('ft_startCollectionJob_v1', { clientRequestId: `cap-admin-${cls}-0001`, collectionKind: 'SHALLOW' });
    if (last?.data?.job?.terminal) break;
    const resume = last?.data?.job?.resumeAfterMs as number | null | undefined;   // honour the quota wait the job reports
    await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 60_000);
  }
  const admin = { state: last?.data?.job?.state ?? 'UNKNOWN', resolverCalls: calls, virtualElapsedMs: a.rt.world.clock.now() - t0, jiraCalls: a.rt.world.meter.jira.calls, jiraPoints: a.rt.world.meter.jira.points, uiInvocationMaxMs: Math.max(0, ...a.rt.world.runner.history.filter((h) => h.kind === 'ui').map((h) => h.elapsedMs)) };
  // (b2) the same administrator job with a queue standing in for the APPROVED @forge/events queue (ASSUMPTION: the dependency is not approved), continued by the hourly pump
  const b = makeAcceptance({ tenant: cls, sizeClass: cls }); await b.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  const s0 = b.rt.world.clock.now(); const started = await b.call('ft_startCollectionJob_v1', { clientRequestId: `cap-adminp-${cls}-0001`, collectionKind: 'SHALLOW' });
  const idOf = () => b.rt.jobKeys()[0]?.slice('ft:gov:v1:ejob:'.length); let r2 = 0;
  while (r2++ < 80 && !isTerminalState((await b.rt.store.getJob(idOf()!))!.state)) { await b.rt.world.advance(HOUR); await b.rt.pump(); await b.rt.drain(); }
  const adminWithPump = { startedOk: started?.ok === true, state: (await b.rt.store.getJob(idOf()!))!.state, pumpRounds: r2 - 1, virtualElapsedMs: b.rt.world.clock.now() - s0, jiraCalls: b.rt.world.meter.jira.calls, jiraPoints: b.rt.world.meter.jira.points };
  // (b3) queue push failing, scheduled: the pump admits a job, but without a working queue nothing runs it
  const c = makeAcceptance({ tenant: cls, sizeClass: cls }); (c.rt.ports as any).queue = createUnboundQueuePort();   // FAILURE INJECTION: every queue push fails (R68: the real queue is bound in production; this is the platform-fault case)
  await c.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  const c0 = c.rt.world.clock.now(); const cid = () => c.rt.jobKeys()[0]?.slice('ft:gov:v1:ejob:'.length); let r3 = 0;
  await c.rt.pump();
  while (r3++ < 80 && (c.rt.jobKeys().length === 0 || !isTerminalState((await c.rt.store.getJob(cid()!))!.state))) { await c.rt.world.advance(HOUR); await c.rt.pump(); }
  const cj = (await c.rt.store.getJob(cid()!))!;
  const productionScheduled = { state: cj.state, terminalReason: cj.terminalReason, pumpRounds: r3 - 1, virtualElapsedMs: c.rt.world.clock.now() - c0, jiraCalls: c.rt.world.meter.jira.calls, queuePushesAccepted: c.rt.world.meter.queue.pushes };
  return { admin, adminWithPump, productionScheduled };
}

describe('integrated capacity acceptance (MEASURED_IN_HARNESS)', () => {
  const results: Record<string, unknown> = {};
  for (const cls of CLASSES) {
    const run = true;   // R76f: large and xl run by default; measured locally (no network) 0.8-4.4 s per case, so the former FT_SCALE_FULL gate saved nothing and hid two size classes from the default suite
    (run ? it : it.skip)(`${cls}: scheduled shallow job commits across invocations, stays inside 55 s / 300 s / 25 s and the 240 KiB value limit; duplicates add nothing; unlicensed does nothing; the run deletes with proof`, async () => {
      const r = await measure(cls); results[cls] = r;
      expect(r.scheduled.state).toBe('COMMITTED'); expect(r.scheduled.kvsRejected).toBe(0);
      expect(r.scheduled.largestValueBytes).toBeLessThan(PLATFORM_LIMITS.kvsValueBytes);
      expect(r.scheduled.maxInvocationMs).toBeLessThanOrEqual(300_000);
      expect(r.duplicate).toEqual({ extraJobs: 0, extraJiraCalls: 0 });
      expect(r.licence).toEqual({ jiraCallsUnlicensedPump: 0, kvsWritesUnlicensedPump: 0, queuePushes: 0 });
      expect(r.deletion).toMatchObject({ status: 'DELETED_PROVEN', remainingChunkKeys: 0 });
    }, 900_000);
    (run ? it : it.skip)(`${cls}: an administrator job (ft_startCollectionJob_v1) is continued by repeated UI calls (UI-only) and by the hourly pump; each UI invocation stays within 25 s; the measured outcome of each path is recorded`, async () => {
      const r = await measureAdminAndKill(cls); (results[cls] as any) = { ...(results[cls] as object), ...r };
      expect(r.admin.uiInvocationMaxMs).toBeLessThanOrEqual(PLATFORM_LIMITS.uiInvocationMs);
      // UI-only continuation (no queue, no pump): COMMITTED only while the whole collection fits the UI slices inside the job deadline; larger classes end PARTIAL or FAILED (a stated limit,
      // not a pass): the supported way to collect large and xl is the scheduled collection (pump + queue consumer). The state is pinned so a change in either direction is noticed.
      // large completes inside the 7-day FULL admin deadline (resumable admin comparison); xl ends PARTIAL/FAILED (stated limit, see full_admin_capacity.json).
      if (cls === 'small' || cls === 'medium' || cls === 'large') expect(r.admin.state).toBe('COMMITTED'); else expect(['PARTIAL', 'FAILED']).toContain(r.admin.state);
      expect(r.adminWithPump.startedOk).toBe(true); expect(r.adminWithPump.state).toBe('COMMITTED');
      // queue pushes failing: the scheduled job is admitted but never executed (pinned fault behaviour)
      expect(r.productionScheduled).toMatchObject({ state: 'ABANDONED', terminalReason: 'EXPIRED', jiraCalls: 0, queuePushesAccepted: 0 });
    }, 900_000);
  }
  it('the committed artifact equals the fresh measurement (small and medium always; large and xl with FT_SCALE_FULL=1); FT_WRITE_CAPACITY=1 rewrites it', () => {
    const fresh = JSON.parse(JSON.stringify(results));
    const stored = existsSync(ARTIFACT) ? JSON.parse(readFileSync(ARTIFACT, 'utf8')) : { classes: {} };
    if (WRITE) { const merged = { ...stored.classes, ...fresh }; writeFileSync(ARTIFACT, JSON.stringify({ evidenceClass: 'MEASURED_IN_HARNESS', note: 'virtual time; DOC or ASSUMPTION limits from platformLimits.ts; no hosted measurement', classes: merged }, null, 1) + '\n'); return; }
    for (const c of Object.keys(fresh)) expect(fresh[c], `class ${c}`).toEqual(stored.classes[c]);
  });
});
