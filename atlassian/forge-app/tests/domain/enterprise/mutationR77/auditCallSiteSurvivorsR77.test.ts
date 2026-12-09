/** R77 mutation triage (auditCallSite): excerpt bounds, truncation, chain verification, unavailability and best-effort outcomes. Synthetic ids only. */
import { describe, it, expect } from 'vitest';
import { auditExcerptInput, bestEffortAudit, MAX_EXCERPT_EVENTS } from '../../../../src/infra/enterprise/auditCallSite';

const cov = (o: Record<string, unknown> = {}) => ({ firstRecordAtUtc: '2026-01-01T00:00:00.000Z', coverageStartKind: 'FROM_FEATURE_ENABLE', historicalGap: false, truncatedByRetention: false, totalKnown: true, total: 3, complete: true, pending: 0, statement: 'S.', ...o });
const rec = (i: number, outcome = 'ALLOWED') => ({ eventId: `evt_${String(i).padStart(32, '0')}`, occurredAtUtc: '2026-06-01T00:00:00.000Z', kind: 'DECISION_RECORDED', outcome, subjectRef: null, entryHash: 'a'.repeat(64), reasonCode: null });
function reader(pages: unknown[]) { const calls: unknown[] = []; return { calls, page: async (q: unknown) => { calls.push(q); return pages[Math.min(calls.length - 1, pages.length - 1)] as never; } }; }
const P = { startUtc: '2026-01-01T00:00:00.000Z', endUtc: '2026-12-31T00:00:00.000Z' };
const pg = (records: unknown[], o: Record<string, unknown> = {}) => ({ records, nextCursor: null, chain: { verified: true, problems: [] }, coverage: cov(), ...o });

describe('auditExcerptInput', () => {
  it('maps INTERRUPTED to FAILED only, keeps other outcomes, and reports a complete known total', async () => {
    const r = reader([pg([rec(1, 'INTERRUPTED'), rec(2, 'ALLOWED')])]);
    const ex = await auditExcerptInput(r as never, 't', P);
    expect(ex.events.map((e) => e.outcome)).toEqual(['FAILED', 'ALLOWED']); expect(ex.totalInPeriod).toBe(2); expect(ex.truncated).toBe(false); expect(ex.chainVerified).toBe(true);
  });
  it('caps at MAX_EXCERPT_EVENTS exactly, marks truncated, drops the total and stops paging even when a next cursor exists', async () => {
    const recs = Array.from({ length: MAX_EXCERPT_EVENTS + 1 }, (_, i) => rec(i));
    const r = reader([pg(recs, { nextCursor: 'more' })]);
    const ex = await auditExcerptInput(r as never, 't', P);
    expect(ex.events.length).toBe(MAX_EXCERPT_EVENTS); expect(ex.truncated).toBe(true); expect(ex.totalInPeriod).toBeNull(); expect(r.calls.length).toBe(1);
    const exact = await auditExcerptInput(reader([pg(recs.slice(0, MAX_EXCERPT_EVENTS))]) as never, 't', P);
    expect(exact.events.length).toBe(MAX_EXCERPT_EVENTS); expect(exact.truncated).toBe(false); expect(exact.totalInPeriod).toBe(MAX_EXCERPT_EVENTS);
  });
  it('an unverified chain stops paging, is never complete, says so, and has no total', async () => {
    const r = reader([pg([rec(1)], { nextCursor: 'more', chain: { verified: false, problems: ['X'] } })]);
    const ex = await auditExcerptInput(r as never, 't', P);
    expect(r.calls.length).toBe(1); expect(ex.chainVerified).toBe(false); expect(ex.coverage.complete).toBe(false); expect(ex.coverage.statement).toContain('did not verify'); expect(ex.totalInPeriod).toBeNull();
  });
  it('a page that is unavailable after a good one yields no total; an unavailable first page yields the honest default coverage', async () => {
    const r = reader([pg([rec(1)], { nextCursor: 'c2' }), { status: 'UNAVAILABLE', code: 'X' }]);
    const ex = await auditExcerptInput(r as never, 't', P);
    expect(r.calls.length).toBe(2); expect(ex.events.length).toBe(1); expect(ex.totalInPeriod).toBeNull();
    const none = await auditExcerptInput(reader([{ status: 'UNAVAILABLE', code: 'X' }]) as never, 't', P);
    expect(none.events).toEqual([]); expect(none.coverage).toMatchObject({ historicalGap: true, truncatedByRetention: false, totalKnown: false, complete: false, firstRecordAtUtc: null }); expect(none.coverage.statement).toContain('could not be read');
  });
  it('follows next cursors until exhausted', async () => {
    const r = reader([pg([rec(1)], { nextCursor: 'c2' }), pg([rec(2)])]);
    const ex = await auditExcerptInput(r as never, 't', P); expect(r.calls.length).toBe(2); expect(ex.events.length).toBe(2); expect(ex.totalInPeriod).toBe(2);
  });
});
describe('bestEffortAudit', () => {
  const base = { tenantId: 't', kind: 'DECISION_RECORDED', subjectRef: null, operationId: 'op-1-0000000', occurredAtUtc: '2026-06-01T00:00:00.000Z', outcome: 'ALLOWED' } as never;
  it('true for APPENDED and REPLAY, false for UNAVAILABLE and for a throw', async () => {
    for (const [s, want] of [['APPENDED', true], ['REPLAY', true], ['UNAVAILABLE', false]] as const) expect(await bestEffortAudit({ append: async () => ({ status: s }) as never }, base)).toBe(want);
    expect(await bestEffortAudit({ append: async () => { throw new Error('x'); } }, base)).toBe(false);
  });
});
