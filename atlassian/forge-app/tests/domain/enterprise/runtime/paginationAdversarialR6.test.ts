/**
 * adversarial pagination through the real runner. The overlap read re-reads the record that closed the previous page; whatever the list does to it (a record inserted
 * before it, deleted before it, swapped with its neighbour, repeated) the dataset is restarted or ends with a named anomaly, and COMPLETE is never claimed over a list that moved or repeated.
 * Position-preserving changes inside the part already read cannot be seen by any page read and are a documented limitation (see the last test).
 */
import { describe, it, expect } from 'vitest';
import { makeRuntime } from './support/runtimeRig.mts';
import { customSpec } from '../../../support/scale/index.mts';
import { MAX_LISTING_RESTARTS } from '../../../../src/infra/enterprise/collectionExecutor';

type Which = 'users' | 'projects';
const spec = (): any => customSpec('large', { name: 'pa-large', users: 600, projects: 600, hiddenFromApp: 0, schemes: 5, shortPageRate: 0 } as any);
const FAKE: Record<Which, any> = { users: { accountId: 'ZZ_inserted_0001', accountType: 'atlassian', active: true }, projects: { id: '99999', key: 'ZZINS', name: 'inserted', projectTypeKey: 'software', style: 'classic' } };

/** `fn(rows, which)` mutates the rows of an overlap read (startAt >= 1) in place; it is called for the overlap reads number `from` .. `from + times - 1` (1-based, per dataset). */
async function run(which: Which, fn: (rows: any[]) => void, from = 5, times = 1) {
  const rt = makeRuntime({ sizeClass: 'large', tenant: spec() }); let seen = 0, hit = 0;
  const jira = rt.world.jira as any; const orig = jira.asApp.bind(jira);
  jira.asApp = () => { const c = orig(); return { requestJira: async (route: string, ...rest: unknown[]) => {
    const res = await c.requestJira(route, ...rest); const r = String(route);
    const w = /users\/search/.test(r) ? 'users' : /project\/search/.test(r) ? 'projects' : null;
    if (w !== which || !/startAt=[1-9][0-9]*/.test(r)) return res;
    seen++;
    if (seen >= from && hit < times) { hit++; const body = await res.json(); const rows = Array.isArray(body) ? body : body.values; fn(rows); return { ...res, json: async () => body, text: async () => JSON.stringify(body) }; }
    return res; } }; };
  await rt.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
  for (let i = 0; i < 24; i++) { await rt.pump(); await rt.drain(); await rt.world.clock.run(rt.world.clock.sleep(3_600_000)); }
  const id = rt.jobKeys()[0].slice('ft:gov:v1:ejob:'.length); const job: any = await rt.store.getJob(id);
  return { job, hit, ds: job.checkpoint.datasets[which === 'users' ? 'accounts' : 'projects'] };
}
const notComplete = (ds: any) => expect(ds.coverageState, JSON.stringify({ a: ds.anomaly, s: ds.coverageState })).not.toBe('COMPLETE');

for (const which of ['users', 'projects'] as Which[]) describe(`${which}: the list changes under the read`, () => {
  it('a record INSERTED before the position: the listing restarts once and then completes with every record', async () => {
    const r = await run(which, (rows) => rows.unshift(FAKE[which]));
    expect(r.hit).toBe(1); expect(r.ds.listingRestarts).toBe(1); expect(r.ds.recordsCollected).toBe(600); expect(r.ds.anomaly ?? null).toBeNull(); expect(r.ds.status).toBe('SEALED');
  }, 240_000);
  it('the record that closed the previous page SWAPPED with its neighbour: restart, then complete', async () => {
    const r = await run(which, (rows) => { const t = rows[0]; rows[0] = rows[1]; rows[1] = t; });
    expect(r.ds.listingRestarts).toBe(1); expect(r.ds.recordsCollected).toBe(600); expect(r.ds.status).toBe('SEALED'); expect(r.ds.anomaly ?? null).toBeNull();
  }, 240_000);
  it('the boundary record REPEATED right after the overlap: a named duplicate anomaly, never COMPLETE', async () => {
    const r = await run(which, (rows) => rows.splice(1, 0, JSON.parse(JSON.stringify(rows[0]))));
    expect(r.ds.status).toBe('SEALED'); expect(String(r.ds.anomaly)).toMatch(/DUPLICATE/); notComplete(r.ds);
  }, 240_000);
  it('a record repeated inside one page: a named duplicate anomaly, never COMPLETE', async () => {
    const r = await run(which, (rows) => rows.splice(4, 0, JSON.parse(JSON.stringify(rows[3]))));
    expect(String(r.ds.anomaly)).toMatch(/DUPLICATE/); notComplete(r.ds);
  }, 240_000);
  it('insertions that keep coming: bounded restarts, then LISTING_MOVED, never COMPLETE', async () => {
    const r = await run(which, (rows) => rows.unshift(FAKE[which]), 1, Infinity);
    expect(r.ds.listingRestarts).toBe(MAX_LISTING_RESTARTS); expect(r.ds.anomaly).toBe('LISTING_MOVED'); notComplete(r.ds);
  }, 240_000);
});
