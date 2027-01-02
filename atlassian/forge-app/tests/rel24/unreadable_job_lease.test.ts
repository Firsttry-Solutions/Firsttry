// REL-24 points 1 and 5: a job record this version cannot read (a field a later version added). While its own ROW says its lease is live, or the execution slot is still held for it, its claim and its execution lock stay; only after both have run out are they freed. LOCAL, SIMULATED.
import { describe, expect, it } from 'vitest';
import { makeAcceptance } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
import { healControl } from '../../src/domain/enterprise/collection/runner';
const SPEC = customSpec('small', { name: 'rel24-lease', users: 120, projects: 25, hiddenFromApp: 3, schemes: 3, shortPageRate: 0 });

describe('REL-24 an unreadable job with a live lease keeps its slot', () => {
  for (const withField of [false, true]) {
    it(`job record with a later field: ${withField}`, async () => {
      const a: any = makeAcceptance({ identity: 'ON', tenant: SPEC as never }); await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
      const w = a.rt.world; const port: any = (a.rt.store as any).port; const or = port.replace.bind(port), og = port.get.bind(port);
      let seen: { id: string; before: any; after: any; insp: any } | null = null; let on = false, id = '';
      port.get = async (k: string) => { const x = await og(k); return on && k === id && x ? { ...x, record: { ...x.record, someLaterField: 1 } } : x; };
      port.replace = async (k: string, row: any, ...z: any[]) => {
        const r = await or(k, row, ...z);
        if (r && !seen && row.record?.lease) {
          id = k; on = withField; const c0 = await a.rt.store.getControl();
          const insp = await a.rt.store.inspectJob(k.slice(k.lastIndexOf(':') + 1)); await healControl(a.rt.store, w.clock.now()); const c1 = await a.rt.store.getControl(); on = false;
          seen = { id: k, before: c0, after: c1, insp };
        }
        return r;
      };
      await a.rt.pump(); await a.rt.drain();
      expect(seen, 'a running job with a lease was observed').not.toBeNull();
      const s = seen as any;
      if (withField) { expect(s.insp.status).toBe('CORRUPT'); expect(s.insp.code, 'the closed code, never content').toBe('UNKNOWN_FIELD'); expect(s.insp.leaseExpiresAtMs, 'from the row column').toBeGreaterThan(w.clock.now()); }
      expect(s.after.active.SCHEDULED_APP, 'its claim on the slot is kept while its lease is live').toBe(s.before.active.SCHEDULED_APP);
      expect(s.after.exec?.jobId ?? null, 'its execution lock is kept').toBe(s.before.exec?.jobId ?? null);
      expect(s.before.exec, 'the job really held the execution lock').not.toBeNull();
    }, 120_000);
  }
  it('after the row lease AND the execution lock have run out, the unreadable job is dead: slot and lock are freed', async () => {
    const a: any = makeAcceptance({ identity: 'ON', tenant: SPEC as never }); await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
    const w = a.rt.world; const port: any = (a.rt.store as any).port; const og = port.get.bind(port); let on = false;
    port.get = async (k: string) => { const x = await og(k); return on && x?.role === 'JOB' ? { ...x, record: { ...x.record, someLaterField: 1 } } : x; };
    await a.rt.pump(); on = true;
    const ids = a.rt.jobKeys(); expect(ids.length).toBeGreaterThan(0);
    const c0 = await a.rt.store.getControl(); expect(c0.active.SCHEDULED_APP).not.toBeNull();
    await w.advance(3 * 3_600_000);   // far beyond a 120 s lease
    const h = await healControl(a.rt.store, w.clock.now());
    const c1 = await a.rt.store.getControl();
    expect(h.releasedActive, 'the dead unreadable job\'s claim is freed').toBeGreaterThanOrEqual(1);
    expect(c1.active.SCHEDULED_APP).toBeNull();
  }, 120_000);
});
