// REL-24 24-3 "40 hours without Jira" and 24-4 "evidence bytes before / during / after": every Jira call fails for 40 virtual hours while the hourly run and the worker keep going,
// then Jira answers again. Evidence already committed must be byte-identical at the three moments; nothing throws; at most one job runs; the settings and control records stay readable; new evidence is committed after the outage.
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { makeAcceptance } from '../support/runtime/acceptanceWorld.mts';
import { customSpec } from '../support/scale/index.mts';
const SPEC = customSpec('small', { name: 'rel24-outage', users: 120, projects: 25, hiddenFromApp: 3, schemes: 3, shortPageRate: 0 });
const HOUR = 3_600_000, MIN = 60_000;

describe('REL-24 forty hours without Jira', () => {
  it('nothing throws, no evidence changes, the control stays readable, and collection resumes when Jira is back; committed evidence bytes are identical before, during and after', async () => {
    const a: any = makeAcceptance({ identity: 'ON', tenant: SPEC as never }); await a.call('ft_setCollectionFlags_v1', { expectedVersion: 0, scheduleEnabled: true });
    const w = a.rt.world; const port: any = (a.rt.store as any).port; const og = port.get.bind(port);
    let threw = 0, maxRunning = 0;
    const round = async () => { for (const f of [() => a.rt.pump(), () => a.rt.drain()]) { try { const q: any = await f(); if (q?.status === 'THREW') threw++; } catch { threw++; } } let running = 0; for (const k of a.rt.jobKeys()) { const row: any = await og(k); if (row?.state === 'RUNNING') running++; } maxRunning = Math.max(maxRunning, running); };
    const committedBytes = async () => { const m: Record<string, string> = {}; for (const k of a.rt.jobKeys()) { const row: any = await og(k); if (row?.state === 'COMMITTED') m[k] = createHash('sha256').update(JSON.stringify(row)).digest('hex'); } return m; };
    const t0 = w.clock.now();
    for (let i = 0; w.clock.now() < t0 + 6 * HOUR && i < 40; i++) { await round(); await w.advance(30 * MIN); }
    const BEFORE = await committedBytes(); expect(Object.keys(BEFORE).length, 'evidence was committed before the outage').toBeGreaterThanOrEqual(1);
    const t1 = w.clock.now();
    w.faults.jiraFault('no-jira', { path: /.*/, nth: 1, times: Number.POSITIVE_INFINITY }, { kind: '5xx', status: 503 });
    let during: Record<string, string> | null = null;
    for (let i = 0; w.clock.now() < t1 + 40 * HOUR && i < 100; i++) {
      await round(); await w.advance(30 * MIN);
      if (!during && w.clock.now() >= t1 + 20 * HOUR) during = await committedBytes();
      if (i % 20 === 0) { const st: any = await a.call('ft_getCollectionStatus_v1', {}); expect(st.ok, 'the status answers during the outage').toBe(true); }
    }
    expect(w.faults.jira[0].fired, 'the outage really happened: Jira calls were refused').toBeGreaterThan(0);
    const AT_END_OF_OUTAGE = await committedBytes();
    (w.faults.jira as any[]).length = 0;   // Jira answers again
    const t2 = w.clock.now();
    for (let i = 0; w.clock.now() < t2 + 30 * HOUR && i < 100; i++) { await round(); await w.advance(30 * MIN); }
    const AFTER = await committedBytes();
    expect(threw, 'the hourly run and the worker never threw in 76 virtual hours').toBe(0);
    expect(maxRunning, 'never two jobs running at once').toBeLessThanOrEqual(1);
    for (const [name, at] of [['during', during!], ['end of outage', AT_END_OF_OUTAGE], ['after', AFTER]] as const) for (const [k, h] of Object.entries(BEFORE)) expect(at[k], `${name}: committed evidence ${k} is byte-identical to before the outage`).toBe(h);
    expect(Object.keys(during!).sort(), 'no evidence was added or removed while Jira was down').toEqual(Object.keys(BEFORE).sort());
    expect(Object.keys(AFTER).length, 'collection resumed: new evidence committed after the outage').toBeGreaterThan(Object.keys(BEFORE).length);
    const st: any = await a.call('ft_getCollectionStatus_v1', {}); expect(st.ok).toBe(true);
  }, 600_000);
});
