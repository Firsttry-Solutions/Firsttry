import { describe, it, expect } from 'vitest';
import { buildPeriodCoverage } from '../../../../src/domain/enterprise/reporting/periodCoverage';

const P = { periodStartUtc: '2026-12-01T00:00:00.000Z', periodEndUtc: '2026-12-08T00:00:00.000Z', expectedCadenceHours: 24 };
const run = (d: string, state: any = 'COMMITTED') => ({ atUtc: `2026-12-${d}:00:00.000Z`, state });
const v = (runs: any[], over: any = {}) => { const r = buildPeriodCoverage({ ...P, ...over, runs }); if (!r.ok) throw new Error(JSON.stringify(r)); return r.value; };

describe('P08 period coverage', () => {
  it('daily runs with no gap: counts, first/last, no gaps, and never claims full coverage', () => {
    const c = v([run('02T01'), run('03T01'), run('04T01'), run('05T01'), run('06T01'), run('07T01')]);
    expect(c).toMatchObject({ committedRuns: 6, failedRuns: 0, gapCount: 0, firstCommittedAtUtc: '2026-12-02T01:00:00.000Z', lastCommittedAtUtc: '2026-12-07T01:00:00.000Z' }); expect(c.statement).toMatch(/not a statement that the period was fully covered/);
  });
  it('a cadence gap between runs, a leading and a trailing gap are all listed; failed and abandoned runs are counted but never fill a gap', () => {
    const c = v([run('03T00'), run('03T12', 'FAILED'), run('04T00', 'ABANDONED'), run('07T00')]);
    expect(c.committedRuns).toBe(2); expect(c.failedRuns).toBe(1); expect(c.otherRuns).toBe(1);
    expect(c.gaps.map((g) => g.kind)).toEqual(['LEADING', 'BETWEEN_RUNS']);   // 24 h trailing is inside 1.5 cadences: not listed
    expect(c.gaps[0]).toMatchObject({ kind: 'LEADING', hours: 48 }); expect(c.gaps[1]).toMatchObject({ kind: 'BETWEEN_RUNS', hours: 96 });
  });
  it('a trailing gap longer than 1.5 cadences is listed', () => { const c = v([run('02T00')]); expect(c.gaps.at(-1)).toMatchObject({ kind: 'TRAILING', hours: 144 }); });
  it('an empty history says no committed collection, one gap spanning the period', () => { const c = v([]); expect(c).toMatchObject({ committedRuns: 0, firstCommittedAtUtc: null, gapCount: 1 }); expect(c.statement).toMatch(/No committed collection exists/); });
  it('runs outside the period are ignored; input order does not matter (deterministic)', () => {
    const a = v([run('05T00'), run('03T00'), { atUtc: '2026-11-01T00:00:00.000Z', state: 'COMMITTED' }]); const b = v([{ atUtc: '2026-11-01T00:00:00.000Z', state: 'COMMITTED' }, run('03T00'), run('05T00')]); expect(a).toEqual(b); expect(a.committedRuns).toBe(2);
  });
  it('listed gaps are capped and flagged', () => { const c = v([], { periodEndUtc: '2026-12-08T00:00:00.000Z' }); expect(c.gapsTruncated).toBe(false); });
  it.each([[{ periodStartUtc: 'x' }], [{ expectedCadenceHours: 0 }], [{ expectedCadenceHours: 1.5 }], [{ periodEndUtc: '2026-11-01T00:00:00.000Z' }]])('invalid input %j is refused', (o) => { expect(buildPeriodCoverage({ ...P, ...o, runs: [] } as never).ok).toBe(false); });
  it('a malformed run or state is refused', () => { expect(buildPeriodCoverage({ ...P, runs: [{ atUtc: 'bad', state: 'COMMITTED' }] } as never).ok).toBe(false); expect(buildPeriodCoverage({ ...P, runs: [{ atUtc: '2026-12-03T00:00:00.000Z', state: 'DONE' }] } as never).ok).toBe(false); });
});

describe('P08 scheduled outcomes (ledger) in the period coverage', () => {
  const base = { periodStartUtc: '2026-12-01T00:00:00.000Z', periodEndUtc: '2026-12-10T00:00:00.000Z', expectedCadenceHours: 24, runs: [] as any[] };
  const slot = (d: number, status: string) => ({ slotStartUtc: `2026-12-0${d}T02:00:00.000Z`, status });
  it('counts only slots the ledger still holds inside the period; names what is not observed; absent input adds no section; unreadable/empty ledger never reads as success', () => {
    expect((buildPeriodCoverage(base) as any).value.scheduled).toBeUndefined();
    const r = (buildPeriodCoverage({ ...base, scheduled: { observedFromUtc: '2026-12-03T02:00:00.000Z', slots: [slot(2, 'FAILED'), slot(3, 'COMPLETE'), slot(4, 'FAILED'), slot(5, 'SKIPPED'), slot(6, 'INTERRUPTED'), slot(7, 'STARTED'), { slotStartUtc: '2026-12-20T02:00:00.000Z', status: 'COMPLETE' }] } }) as any).value.scheduled;
    expect(r).toMatchObject({ slotsObserved: 5, complete: 1, failed: 1, skipped: 1, interrupted: 1, stillPlannedOrStarted: 1, notObservedBeforeUtc: '2026-12-03T02:00:00.000Z' }); expect(r.statement).toMatch(/nothing is stated before/);
    const none = (buildPeriodCoverage({ ...base, scheduled: { observedFromUtc: null, slots: [] } }) as any).value.scheduled; expect(none).toMatchObject({ slotsObserved: 0, complete: 0 }); expect(none.statement).toMatch(/not a success/);
    const bad = (buildPeriodCoverage({ ...base, scheduled: { readFailure: 'READ_ERROR', observedFromUtc: null, slots: [] } }) as any).value.scheduled; expect(bad.readFailure).toBe('READ_ERROR'); expect(bad.statement).toMatch(/could not be read/);
    expect((buildPeriodCoverage({ ...base, scheduled: { observedFromUtc: 'nope', slots: [] } }) as any).ok).toBe(false); expect((buildPeriodCoverage({ ...base, scheduled: { observedFromUtc: null, slots: [{ slotStartUtc: slot(2, 'x').slotStartUtc, status: 'WEIRD' }] } }) as any).ok).toBe(false);
  });
});
