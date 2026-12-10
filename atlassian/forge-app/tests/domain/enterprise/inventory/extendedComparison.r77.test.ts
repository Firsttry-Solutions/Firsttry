import { describe, it, expect } from 'vitest';
import { compareExtendedCaptures, comparisonDisplay, MAX_ENTRIES_PER_DATASET, MAX_SIDE_ITEMS, MAX_TOTAL_ITEMS, type Capture } from '../../../../src/domain/enterprise/inventory/extendedComparison';
import { EXTENDED_DATASET_IDS, type CoverageState } from '../../../../src/domain/enterprise/inventory/extendedDatasets';

const cap = (items: unknown[], state: CoverageState = 'COMPLETE', at = '2026-12-01T00:00:00.000Z'): Capture => ({ collectedAtUtc: at, state, reason: null, items });
const w = (i: string, n: string, a: number | null = null, c: string | null = null) => ({ i, n, a, b: null, c });
const one = (before: Capture | null, after: Capture | null, id: (typeof EXTENDED_DATASET_IDS)[number] = 'workflows') => compareExtendedCaptures({ [id]: { before, after } }, [id]);
const ds = (r: ReturnType<typeof one>) => r.datasets[0];

describe('extended configuration comparison (pure)', () => {
  it('COMPLETE vs COMPLETE: added, removed, changed (rename and attribute) in a deterministic order, with a stable hash', () => {
    const before = cap([w('3', 'C'), w('1', 'Alpha', 2), w('2', 'Beta'), w('9', 'Gone')]);
    const after = cap([w('1', 'Alpha2', 3), w('2', 'Beta'), w('4', 'New'), w('3', 'C')]);
    const r = one(before, after);
    expect(ds(r)).toMatchObject({ status: 'COMPARED', reason: null, counts: { added: 1, removed: 1, changed: 1 }, omitted: 0 });
    expect(ds(r).entries.map((e) => [e.kind, e.id, e.changes ?? null])).toEqual([['ADDED', '4', null], ['REMOVED', '9', null], ['CHANGED', '1', ['name', 'a']]]);
    expect(r.status).toBe('CHANGES_OBSERVED');
    expect(one(cap([...before.items].reverse()), cap([...after.items].reverse())).comparisonHash).toBe(r.comparisonHash);
    expect(one(before, cap([...after.items, w('5', 'X')])).comparisonHash).not.toBe(r.comparisonHash);
  });
  it('identical COMPLETE captures: NO_CHANGE_IN_COMPARED_DATASETS, and the statement limits it to the compared datasets', () => {
    const r = one(cap([w('1', 'A')]), cap([w('1', 'A')]));
    expect(r.status).toBe('NO_CHANGE_IN_COMPARED_DATASETS'); expect(r.compared).toBe(1); expect(r.statement).toMatch(/only for the datasets that were compared/);
  });
  it('NEGATIVE: unknown, permission-denied, partial, disabled or missing sides are NOT_COMPARABLE and never "no change" or "removed"', () => {
    const good = cap([w('1', 'A')]);
    for (const bad of ['NOT_PERMITTED', 'UNKNOWN', 'PARTIAL', 'DISABLED'] as const) {
      for (const [b, a, expect_] of [[good, cap([], bad), `CURRENT_${bad}`], [cap([], bad), good, `PREVIOUS_${bad}`]] as const) {
        const r = one(b, a);
        expect(ds(r)).toMatchObject({ status: 'NOT_COMPARABLE', reason: expect_, counts: null, entries: [] });
        expect(r.status).toBe('NOTHING_COMPARABLE'); expect(r.status).not.toBe('NO_CHANGE_IN_COMPARED_DATASETS');
      }
    }
    expect(ds(one(null, good)).reason).toBe('NO_PREVIOUS_CAPTURE'); expect(ds(one(good, null)).reason).toBe('NO_CURRENT_CAPTURE'); expect(ds(one(null, null)).reason).toBe('NEVER_COLLECTED');
    expect(one(null, null).status).toBe('NO_DATA');
    const empties = cap([], 'NOT_PERMITTED'); const txt = JSON.stringify(comparisonDisplay(one(good, empties), null));
    expect(txt).toMatch(/not a statement that nothing changed/); expect(comparisonDisplay(one(good, empties), null).sections[0].rows[0].state).toBe('NOT_AVAILABLE');
  });
  it('an unreadable dataset beside a compared one does not turn the overall status into a clean result about the whole site', () => {
    const r = compareExtendedCaptures({ workflows: { before: cap([w('1', 'A')]), after: cap([w('1', 'A')]) }, screens: { before: cap([w('1', 'S')]), after: cap([], 'NOT_PERMITTED') } }, ['workflows', 'screens']);
    expect(r).toMatchObject({ status: 'NO_CHANGE_IN_COMPARED_DATASETS', compared: 1, notComparable: 1 });
    expect(r.datasets.find((d) => d.id === 'screens')).toMatchObject({ status: 'NOT_COMPARABLE', reason: 'CURRENT_NOT_PERMITTED' });
  });
  it('bounded cost: oversize side, total budget exhaustion and the output cap with an exact omitted count', () => {
    const big = (n: number) => cap(Array.from({ length: n }, (_, i) => w(`i${i}`, `n${i}`)));
    expect(ds(one(big(MAX_SIDE_ITEMS + 1), big(1))).reason).toBe('SIDE_TOO_LARGE');
    const per = MAX_SIDE_ITEMS; const needed = Math.ceil(MAX_TOTAL_ITEMS / (2 * per)) + 1;   // datasets that no longer fit
    const ids = EXTENDED_DATASET_IDS.filter((x) => x !== 'auditLogSummary').slice(0, needed + 1);
    const caps = Object.fromEntries(ids.map((id) => [id, { before: big(per), after: big(per) }]));
    const r = compareExtendedCaptures(caps, ids);
    expect(r.datasets.filter((d) => d.status === 'COMPARED').length).toBe(Math.floor(MAX_TOTAL_ITEMS / (2 * per)));
    expect(r.datasets.filter((d) => d.reason === 'BUDGET_EXHAUSTED').length).toBe(ids.length - Math.floor(MAX_TOTAL_ITEMS / (2 * per)));
    const many = one(cap([]), big(MAX_ENTRIES_PER_DATASET + 25));
    expect(ds(many).entries.length).toBe(MAX_ENTRIES_PER_DATASET); expect(ds(many)).toMatchObject({ omitted: 25, counts: { added: MAX_ENTRIES_PER_DATASET + 25 } });
  });
  it('hostile items: duplicate or malformed ids refuse the dataset; personal data, extra properties and control characters never reach the output', () => {
    expect(ds(one(cap([w('1', 'A'), w('1', 'B')]), cap([w('1', 'A')]))).reason).toBe('ITEMS_MALFORMED');
    expect(ds(one(cap([{ i: '../x', n: 'A' }]), cap([]))).reason).toBe('ITEMS_MALFORMED');
    expect(ds(one(cap([null as never]), cap([]))).reason).toBe('ITEMS_MALFORMED');
    const evil = { i: '7', n: 'ann@example.com', a: 1, b: null, c: 'x\u0000y', accountId: '5b10ac8d82e05b22cc7d4ef5', displayName: 'Ada Lovelace' };
    const r = one(cap([]), cap([evil, { ...w('8', `Name\u0007${'z'.repeat(300)}`) }]));
    const text = JSON.stringify(r) + JSON.stringify(comparisonDisplay(r, null));
    expect(text).not.toMatch(/ann@example|5b10ac8d|Ada|accountId|displayName|\\u0000|\\u0007/);
    expect(ds(r).entries.find((e) => e.id === '7')!.name).toBeNull(); expect((ds(r).entries.find((e) => e.id === '8')!.name ?? '').length).toBeLessThanOrEqual(120);
  });
  it('the audit log summary is never compared (windowed data)', () => {
    expect(ds(one(cap([w('2026-01-01|x', '')]), cap([]), 'auditLogSummary'))).toMatchObject({ status: 'NOT_COMPARABLE', reason: 'NOT_COMPARED_BY_DESIGN_WINDOWED_DATA' });
  });
});
