/** Overlap read through the real executor: a listing that shifts between pages is detected (LISTING_MOVED), never reported COMPLETE; a quiet listing completes with exactly the expected records. */
import { describe, it, expect } from 'vitest';
import { makeRuntime } from './support/runtimeRig.mts';
import { customSpec } from '../../../support/scale/index.mts';
import { MAX_LISTING_RESTARTS } from '../../../../src/infra/enterprise/collectionExecutor';

const spec = () => customSpec('large', { name: 'lm-large', users: 400, projects: 400, hiddenFromApp: 0, schemes: 5, shortPageRate: 0 } as any);

async function run(shift: null | 'users' | 'projects', persistent = false) {
  const rt = makeRuntime({ sizeClass: 'large', tenant: spec() });
  await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  const jira = rt.world.jira as any; const orig = jira.asApp.bind(jira); const seen: Record<string, number> = { users: 0, projects: 0 }; const done: Record<string, boolean> = {};
  jira.asApp = () => { const c = orig(); return { requestJira: async (route: string, ...rest: unknown[]) => {
    const res = await c.requestJira(route, ...rest); const r = String(route);
    const which = /users\/search/.test(r) ? 'users' : /project\/search/.test(r) ? 'projects' : null;
    if (which === null) return res;
    seen[which]++;
    const overlapRead = /startAt=[1-9][0-9]*/.test(r); if (shift === which && overlapRead && (persistent || !done[which])) { done[which] = true;   // a record ahead of the position is deleted between the first and the second page: everything after it shifts one place
      const body = await res.json(); const arr = Array.isArray(body) ? body : body.values; arr.shift();
      return { ...res, json: async () => body, text: async () => JSON.stringify(body) };
    }
    return res; } }; };
  for (let i = 0; i < 12; i++) { await rt.pump(); await rt.drain(); await rt.world.clock.run(rt.world.clock.sleep(3_600_000)); }
  const id = rt.jobKeys()[0].slice('ft:gov:v1:ejob:'.length); const job: any = await rt.store.getJob(id);
  const ds = (k: string) => job.checkpoint.datasets[k];
  return { users: ds('accounts'), projects: ds('projects'), seen };
}

describe('overlap read detects a moved listing', () => {
  it('quiet site: accounts and projects complete with exactly the expected counts and no anomaly', async () => {
    const r = await run(null);
    expect(r.users.recordsCollected).toBe(400); expect(r.users.anomaly ?? null).toBeNull();
    expect(r.projects.recordsCollected).toBe(400); expect(r.projects.anomaly ?? null).toBeNull();
  }, 120_000);
  it('a listing that moves once is restarted from the beginning and then completes with the exact counts (restart recorded)', async () => {
    for (const w of ['users', 'projects'] as const) {
      const q = await run(null); const dq = w === 'users' ? q.users : q.projects;
      const r = await run(w); const d = w === 'users' ? r.users : r.projects;
      expect(d.listingRestarts, w).toBe(1); expect(d.anomaly ?? null, w).toBeNull(); expect(d.recordsCollected, w).toBe(400); expect(d.coverageState, w).toBe(dq.coverageState);   // the same coverage as a quiet run (what it is without an administrator comparison is not changed by a restart)
    }
  }, 120_000);
  it('a listing that keeps moving is restarted a bounded number of times and then sealed LISTING_MOVED, never COMPLETE', async () => {
    for (const w of ['users', 'projects'] as const) {
      const r = await run(w, true); const d = w === 'users' ? r.users : r.projects;
      expect(d.listingRestarts, w).toBe(MAX_LISTING_RESTARTS); expect(d.anomaly, w).toBe('LISTING_MOVED'); expect(d.coverageState, w).not.toBe('COMPLETE');
    }
  }, 120_000);
});
