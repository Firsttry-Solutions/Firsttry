/**
 * a listing that moves AFTER earlier batches were saved is restarted from the beginning through the real runner, in the scheduled and the administrator path,
 * for accounts and for projects. The restart is a NAMED step of the progression rule (see checkProgression); every other regression stays refused.
 */
import { describe, it, expect } from 'vitest';
import { makeRuntime } from './support/runtimeRig.mts';
import { makeAcceptance } from '../../../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../../../support/scale/index.mts';
import { MAX_LISTING_RESTARTS } from '../../../../src/infra/enterprise/collectionExecutor';

type Which = 'users' | 'projects';
const spec = (): any => customSpec('large', { name: 'lr-large', users: 600, projects: 600, hiddenFromApp: 0, schemes: 5, shortPageRate: 0 } as any);
const who = { accountId: 'SYN_admin' };

/** Deletes one record ahead of the position on the Nth overlap read (N >= 5: batch 1, which saved a chunk, is behind us) of `which`; `times` moves in all (Infinity = every later overlap read from N on). */
function mover(rt: any, which: Which, firstAt: number, times: number, log: { moves: number; overlapReads: number }) {
  const jira = rt.world.jira as any; const orig = jira.asApp.bind(jira);
  jira.asApp = () => { const c = orig(); return { requestJira: async (route: string, ...rest: unknown[]) => {
    const res = await c.requestJira(route, ...rest); const r = String(route);
    const w = /users\/search/.test(r) ? 'users' : /project\/search/.test(r) ? 'projects' : null;
    if (w !== which || !/startAt=[1-9][0-9]*/.test(r)) return res;
    log.overlapReads++;
    if (log.overlapReads >= firstAt && log.moves < times) { log.moves++;
      const body = await res.json(); const arr = Array.isArray(body) ? body : body.values; arr.shift();
      return { ...res, json: async () => body, text: async () => JSON.stringify(body) };
    }
    return res; } }; };
}
async function scheduled(which: Which, firstAt: number, times: number) {
  const rt = makeRuntime({ sizeClass: 'large', tenant: spec() }); const log = { moves: 0, overlapReads: 0 };
  await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  mover(rt, which, firstAt, times, log);
  for (let i = 0; i < 24; i++) { await rt.pump(); await rt.drain(); await rt.world.clock.run(rt.world.clock.sleep(3_600_000)); }
  const id = rt.jobKeys()[0].slice('ft:gov:v1:ejob:'.length); const job: any = await rt.store.getJob(id);
  return { job, log, rt };
}
async function admin(which: Which, firstAt: number, times: number) {
  const a: any = makeAcceptance({ identity: 'ON', tenant: spec(), sizeClass: 'large' } as never); const log = { moves: 0, overlapReads: 0 };
  mover(a.rt, which, firstAt, times, log);
  let last: any;
  for (let i = 0; i < 400; i++) {
    last = await a.call('ft_startCollectionJob_v1', { clientRequestId: 'lr-admin-0001', collectionKind: 'FULL' }, who);
    if (last?.data?.job?.terminal) break;
    const resume = last?.data?.job?.resumeAfterMs as number | null | undefined;
    await a.rt.world.advance(resume && resume > a.rt.world.clock.now() ? resume - a.rt.world.clock.now() + 1_000 : 2_000);
  }
  const job: any = await a.rt.store.getJob(last.data.job.jobId);
  return { job, log, rt: a.rt };
}
const dsOf = (job: any, w: Which) => job.checkpoint.datasets[w === 'users' ? 'accounts' : 'projects'];

describe('a listing that moves after saved batches is restarted, not refused', () => {
  for (const ctx of ['scheduled', 'admin'] as const) for (const w of ['users', 'projects'] as const) {
    it(`${ctx} / ${w}: one move in batch 2 restarts the listing once and the job completes with every record`, async () => {
      const r = await (ctx === 'scheduled' ? scheduled : admin)(w, 5, 1);
      expect(r.log.moves).toBe(1);
      const d = dsOf(r.job, w);
      expect(r.job.terminalReason, 'never ATTEMPTS_EXHAUSTED').not.toBe('ATTEMPTS_EXHAUSTED');
      expect(d.listingRestarts).toBe(1); expect(d.anomaly ?? null).toBeNull(); expect(d.recordsCollected).toBe(600); expect(d.status).toBe('SEALED');
    }, 240_000);
  }

  for (const ctx of ['scheduled', 'admin'] as const) for (const w of ['users', 'projects'] as const) {
    it(`${ctx} / ${w}: two moves restart twice and complete; a listing that keeps moving ends LISTING_MOVED after the maximum, never COMPLETE, and the other datasets are still published`, async () => {
      const run = ctx === 'scheduled' ? scheduled : admin;
      const two = await run(w, 5, 2); const d2 = dsOf(two.job, w);
      expect(two.log.moves).toBe(2); expect(d2.listingRestarts).toBe(2); expect(d2.anomaly ?? null).toBeNull(); expect(d2.recordsCollected).toBe(600); expect(d2.status).toBe('SEALED');
      const keep = await run(w, 5, Infinity); const dk = dsOf(keep.job, w);
      expect(dk.listingRestarts, 'bounded: exactly the maximum').toBe(MAX_LISTING_RESTARTS); expect(dk.anomaly).toBe('LISTING_MOVED'); expect(dk.status).toBe('SEALED'); expect(dk.coverageState).not.toBe('COMPLETE');
      expect(keep.job.state, 'the job still ends with a committed (partial) result').toBe('COMMITTED');
      const others = Object.entries(keep.job.checkpoint.datasets).filter(([k, v]: any) => k !== (w === 'users' ? 'accounts' : 'projects') && v.status === 'SEALED');
      expect(others.length, 'the other datasets were still sealed and published').toBeGreaterThanOrEqual(1);
    }, 300_000);
  }
});
