// REL-24 points 1, 2 and 5 end to end (LOCAL, SIMULATED, the rig's real validator and handlers): a job that a LATER version wrote with a field this version does not know. This version skips it (0 failures of the hourly run), the next due collection starts, and when the later version comes back the job that lost its slot ends by name (ABANDONED / SUPERSEDED): it never runs or commits beside the newer run.
import { describe, expect, it } from 'vitest';
import { makeAcceptance } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
const HOUR = 3_600_000, MIN = 60_000;
const SPEC = customSpec('small', { name: 'rel24-two', users: 120, projects: 25, hiddenFromApp: 3, schemes: 3, shortPageRate: 0 });

describe('REL-24 the job of a later version, then the later version returns', () => {
  for (const [BACK, JIRA] of [[30, 32], [30, 20]]) {
    it(`this version runs from 20 min to ${BACK} h; Jira answers again at ${JIRA} h`, async () => {
      const a: any = makeAcceptance({ identity: 'ON', tenant: SPEC as never }); await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
      const w = a.rt.world, t0 = w.clock.now();
      const port: any = (a.rt.store as any).port; const or = port.replace.bind(port), og = port.get.bind(port), ol = port.listByPhase.bind(port);
      let on = false, id = ''; let wrote = 0;
      const fix = (k: string, x: any) => (on && k === id && x ? { ...x, record: { ...x.record, someLaterField: 1 } } : x);
      port.replace = async (k: string, ...z: any[]) => { if (on && k === id) wrote++; return or(k, ...z); };
      port.get = async (k: string) => fix(k, await og(k));
      port.listByPhase = async (...z: any[]) => { const p = await ol(...z); return { ...p, rows: p.rows.map((r: any) => ({ ...r, row: fix(r.key, r.row) })) }; };
      w.faults.jiraFault('j', { path: /users\/search/, nth: 2, times: Infinity }, { kind: '429', retryAfterSec: 1800 });
      w.clock.at(t0 + 20 * MIN, () => { id = a.rt.jobKeys()[0]; on = true; });
      w.clock.at(t0 + BACK * HOUR, () => { on = false; });
      w.clock.at(t0 + JIRA * HOUR, () => { w.faults.clear(); });
      let threw = 0, maxRunning = 0;
      const look = async () => { let running = 0; for (const k of a.rt.jobKeys()) { const row: any = await og(k); if (row.state === 'RUNNING') running++; } maxRunning = Math.max(maxRunning, running); };
      for (let i = 0; w.clock.now() < t0 + 100 * HOUR && i < 300; i++) for (const f of [() => a.rt.pump(), () => a.rt.drain()]) { try { const q: any = await f(); if (q?.status === 'THREW') threw++; } catch { threw++; } await look(); await w.advance(HOUR / 2); }
      expect(threw, 'the hourly run and the worker never threw because of the unreadable record (before: one failure every hour)').toBe(0);
      expect(wrote, 'this version never wrote the unreadable job').toBe(0);
      expect(maxRunning, 'never two jobs running at once').toBeLessThanOrEqual(1);
      const rows: any[] = []; for (const k of a.rt.jobKeys()) rows.push({ k, ...(await og(k)) });
      const later = rows.find((r) => r.k === id)!;
      expect(later.state, 'the later version\'s job lost its slot when its claim was freed: it ends by name').toBe('ABANDONED');
      expect(later.record.terminalReason).toBe('SUPERSEDED');
      const recs: string[] = []; let cur: string | null = null;
      do { const pg: any = await a.rt.kv.list('ft:gov:v1:run:', cur ?? undefined); for (const e of pg.keys ?? pg.items ?? []) { const v: any = await a.rt.kv.get(typeof e === 'string' ? e : e.key); recs.push(JSON.stringify(v)); } cur = pg.nextCursor ?? null; } while (cur);
      expect(recs.some((r) => /INTERRUPTED/.test(r) && /JOB_UNREADABLE/.test(r)), 'the slot of the unreadable job is closed in the run ledger as INTERRUPTED with the reason JOB_UNREADABLE').toBe(true);
      const committed = rows.filter((r) => r.state === 'COMMITTED').sort((x, y) => x.updatedAt - y.updatedAt);
      expect(committed.length, 'new collections started and committed while the record was unreadable').toBeGreaterThanOrEqual(2);
      const newest = rows.filter((r) => r.k !== id).sort((x, y) => y.createdAt - x.createdAt)[0];
      expect(committed[committed.length - 1].k, 'the newest evidence is the newest run, never an older run that committed late').toBe(newest.k);
    }, 400_000);
  }
});
