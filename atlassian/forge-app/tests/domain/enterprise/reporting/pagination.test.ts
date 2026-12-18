/**
 * Lane 4 (C): bounded retrieval. Cursor pagination with stable ordering for risks (dashboard widget list), campaigns, decisions, exceptions, remediation and
 * audit history. Written before the implementation (recorded red: the module did not exist).
 */
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_PAGE_LIMIT, MAX_SCAN_ITEMS, paginate, pageRisks, pageCampaigns, pageDecisions, pageExceptions, pageRemediation, pageAuditHistory, decodeCursor,
  type CampaignRowDto, type DecisionRowDto, type ExceptionRowDto, type RemediationRowDto, type AuditRowDto, type RiskRowDto, type ListSpec,
} from '../../../../src/domain/enterprise/reporting/pagination';
import { MAX_PAGE_LIMIT } from '../../../../src/domain/enterprise/sharedContracts';

const hex = (n: number) => n.toString(16).padStart(32, '0');
const spec: ListSpec<{ id: string; rank: number; at: string }> = { kind: 'RISKS', key: x => [x.rank, x.at], directions: ['desc', 'asc'], id: x => x.id };
const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `id${String(i).padStart(4, '0')}`, rank: i % 4, at: `2026-12-0${1 + (i % 5)}T00:00:00.000Z` }));
const walk = <T>(all: T[], limit: number, s: ListSpec<any>, f = 'f') => {
  const seen: T[] = []; let cursor: string | null = null; let pages = 0;
  for (;;) {
    const r: any = paginate(all, { cursor, limit }, s, { hash: f }); if (!r.ok) throw new Error(r.code);
    expect(r.page.items.length).toBeLessThanOrEqual(limit);
    seen.push(...r.page.items); pages++;
    if (r.page.nextCursor === null) return { seen, pages };
    cursor = r.page.nextCursor; if (pages > 1000) throw new Error('runaway');
  }
};

describe('limits and bounds', () => {
  it('defaults to a bounded page and refuses limits outside 1..MAX_PAGE_LIMIT instead of silently widening them', () => {
    expect(DEFAULT_PAGE_LIMIT).toBeLessThanOrEqual(MAX_PAGE_LIMIT); expect(MAX_PAGE_LIMIT).toBe(100);
    const r: any = paginate(items(300), { cursor: null, limit: undefined as any }, spec, { hash: 'f' });
    expect(r.page.items).toHaveLength(DEFAULT_PAGE_LIMIT);
    for (const limit of [0, -1, 101, 1.5, NaN, Infinity, '10' as any, null as any]) expect(paginate(items(5), { cursor: null, limit }, spec, { hash: 'f' }), String(limit)).toEqual({ ok: false, code: 'LIMIT_INVALID' });
    expect((paginate(items(500), { cursor: null, limit: 100 }, spec, { hash: 'f' }) as any).page.items).toHaveLength(100);
  });
  it('refuses an input larger than the scan bound (callers must filter first): no unbounded list is ever processed or returned', () => {
    expect(MAX_SCAN_ITEMS).toBeLessThanOrEqual(50_000);
    expect(paginate(new Array(MAX_SCAN_ITEMS + 1).fill(items(1)[0]), { cursor: null, limit: 10 }, spec, { hash: 'f' })).toEqual({ ok: false, code: 'SCAN_LIMIT_EXCEEDED' });
  });
  it('an empty list is an empty page with no cursor and a total of zero', () => {
    expect(paginate([], { cursor: null, limit: 10 }, spec, { hash: 'f' })).toEqual({ ok: true, page: { items: [], nextCursor: null, total: 0, truncated: false } });
  });
});

describe('cursor semantics and stable ordering', () => {
  it('walking cursors returns every item exactly once, in the declared order, in pages of at most the limit', () => {
    const all = items(250);
    const { seen, pages } = walk(all, 37, spec);
    expect(seen).toHaveLength(250); expect(new Set(seen.map(x => x.id)).size).toBe(250); expect(pages).toBe(Math.ceil(250 / 37));
    const expected = [...all].sort((a, b) => b.rank - a.rank || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0) || (a.id < b.id ? -1 : 1));
    expect(seen.map(x => x.id)).toEqual(expected.map(x => x.id));
  });
  it('the order does not depend on the order of the input, and ties are broken by id', () => {
    const all = items(120); const shuffled = [...all].sort((a, b) => ((a.id.charCodeAt(5) * 7919) % 13) - ((b.id.charCodeAt(5) * 7919) % 13) || (a.id < b.id ? 1 : -1));
    expect(walk(shuffled, 25, spec).seen.map(x => x.id)).toEqual(walk(all, 25, spec).seen.map(x => x.id));
    const ties = Array.from({ length: 10 }, (_, i) => ({ id: `t${9 - i}`, rank: 1, at: 'x' }));
    expect((paginate(ties, { cursor: null, limit: 10 }, spec, { hash: 'f' }) as any).page.items.map((x: any) => x.id)).toEqual(['t0', 't1', 't2', 't3', 't4', 't5', 't6', 't7', 't8', 't9']);
  });
  it('numbers compare numerically, not as text', () => {
    const s: ListSpec<{ id: string; n: number }> = { kind: 'RISKS', key: x => [x.n], directions: ['asc'], id: x => x.id };
    const r: any = paginate([{ id: 'a', n: 10 }, { id: 'b', n: 9 }, { id: 'c', n: 100 }], { cursor: null, limit: 5 }, s, { hash: 'f' });
    expect(r.page.items.map((x: any) => x.n)).toEqual([9, 10, 100]);
  });
  it('is stable under concurrent change between pages: an insert before the cursor is neither repeated nor skipped, an insert after it appears once, a delete is harmless', () => {
    const all = items(60); const first: any = paginate(all, { cursor: null, limit: 20 }, spec, { hash: 'f' });
    const lastSeen = first.page.items[19];
    const before = { id: 'new-before', rank: 3, at: '2026-12-01T00:00:00.000Z' };   // sorts at the very start (rank 3 first)
    const after = { id: 'zz-after', rank: 0, at: '2026-12-05T00:00:00.000Z' };      // sorts near the end
    const changed = [...all.filter(x => x.id !== lastSeen.id), before, after];
    const rest = walk(changed, 20, spec).seen;                                          // a fresh walk shows the new state
    const second: any = paginate(changed, { cursor: first.page.nextCursor, limit: 100 }, spec, { hash: 'f' });
    const ids = second.page.items.map((x: any) => x.id);
    expect(ids).not.toContain('new-before'); expect(ids).toContain('zz-after');
    expect(ids.filter((i: string) => first.page.items.some((f: any) => f.id === i))).toEqual([]);
    const union = [...first.page.items.map((x: any) => x.id), ...ids];
    expect(new Set(union).size).toBe(union.length);
    expect(rest.map(x => x.id)).toContain('new-before');
  });
  it('rejects a modified, truncated, oversized, foreign-kind or foreign-filter cursor', () => {
    const r: any = paginate(items(50), { cursor: null, limit: 10 }, spec, { hash: 'filterA' }); const c: string = r.page.nextCursor;
    expect(decodeCursor(c, 'RISKS', 'filterA')).toMatchObject({ ok: true });
    const bad = (cursor: string) => (paginate(items(50), { cursor, limit: 10 }, spec, { hash: 'filterA' }) as any).code;
    expect(bad(c.slice(0, -3))).toBe('CURSOR_INVALID');
    expect(bad(Buffer.from(JSON.stringify({ v: 1, k: 'RISKS', f: 'filterA', a: [0, 'x', 'id0001'], c: '0'.repeat(16) })).toString('base64url'))).toBe('CURSOR_INVALID');
    expect(bad('a'.repeat(5000))).toBe('CURSOR_INVALID'); expect(bad('')).toBe('CURSOR_INVALID'); expect(bad('!!!')).toBe('CURSOR_INVALID'); expect(bad(42 as any)).toBe('CURSOR_INVALID');
    expect((paginate(items(50), { cursor: c, limit: 10 }, { ...spec, kind: 'CAMPAIGNS' }, { hash: 'filterA' }) as any).code).toBe('CURSOR_KIND_MISMATCH');
    expect((paginate(items(50), { cursor: c, limit: 10 }, spec, { hash: 'filterB' }) as any).code).toBe('CURSOR_FILTER_MISMATCH');
    const tampered = JSON.parse(Buffer.from(c, 'base64url').toString()); tampered.a[0] = 99;
    expect(bad(Buffer.from(JSON.stringify(tampered)).toString('base64url'))).toBe('CURSOR_INVALID');
  });
  it('reports a total that is the count of matching items (not of the page) and marks a page truncated exactly while more remain', () => {
    const r1: any = paginate(items(90), { cursor: null, limit: 40 }, spec, { hash: 'f' });
    expect(r1.page).toMatchObject({ total: 90, truncated: true }); expect(r1.page.nextCursor).toEqual(expect.any(String));
    const r3: any = paginate(items(90), { cursor: (paginate(items(90), { cursor: r1.page.nextCursor, limit: 40 }, spec, { hash: 'f' }) as any).page.nextCursor, limit: 40 }, spec, { hash: 'f' });
    expect(r3.page).toMatchObject({ total: 90, truncated: false, nextCursor: null }); expect(r3.page.items).toHaveLength(10);
  });
});

describe('list DTO pages', () => {
  const T = (d: number, h = 0) => `2026-12-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00.000Z`;
  const ev = { snapshotId: 'snap1', contentHash: 'a'.repeat(64) };
  it('risks: highest severity first, then most recently seen; filter by status; cursor binds the filter', () => {
    const rows: RiskRowDto[] = Array.from({ length: 30 }, (_, i) => ({ riskId: `r${i}`, findingId: 'PUBLIC_PROJECT_ACCESS', projectId: String(10000 + i), severity: (['HIGH', 'MEDIUM', 'LOW', 'INFO'] as const)[i % 4], status: i % 3 ? 'RISK_OPEN' : 'RISK_ACCEPTED_ACTIVE', firstSeenUtc: T(1), lastSeenUtc: T(1 + (i % 9)), snapshotsPresent: i, evidence: ev }));
    const p: any = pageRisks(rows, { cursor: null, limit: 10 }); expect(p.page.items[0].severity).toBe('HIGH');
    expect(p.page.items.map((x: RiskRowDto) => x.severity)).toEqual([...p.page.items.map((x: RiskRowDto) => x.severity)].sort((a: string, b: string) => ['HIGH', 'MEDIUM', 'LOW', 'INFO'].indexOf(a) - ['HIGH', 'MEDIUM', 'LOW', 'INFO'].indexOf(b)));
    const f: any = pageRisks(rows, { cursor: null, limit: 5 }, { status: 'RISK_OPEN' }); expect(f.page.items.every((x: RiskRowDto) => x.status === 'RISK_OPEN')).toBe(true);
    expect((pageRisks(rows, { cursor: f.page.nextCursor, limit: 5 }, { status: 'RISK_ACCEPTED_ACTIVE' }) as any).code).toBe('CURSOR_FILTER_MISMATCH');
  });
  it('campaigns: active and nearest due date first; decisions: newest first; exceptions: soonest expiry first; remediation: planned date first; audit: newest first', () => {
    const camps: CampaignRowDto[] = [{ campaignId: 'c1', title: 'A', state: 'COMPLETED', startsAtUtc: T(1), dueAtUtc: T(5), itemsTotal: 4, itemsDecided: 4, itemsApproved: 4, scopeProjectCount: 3, evidence: ev }, { campaignId: 'c2', title: 'B', state: 'ACTIVE', startsAtUtc: T(2), dueAtUtc: T(9), itemsTotal: 4, itemsDecided: 1, itemsApproved: 0, scopeProjectCount: 3, evidence: ev }, { campaignId: 'c3', title: 'C', state: 'ACTIVE', startsAtUtc: T(2), dueAtUtc: T(7), itemsTotal: 4, itemsDecided: 2, itemsApproved: 1, scopeProjectCount: 3, evidence: ev }];
    expect((pageCampaigns(camps, { cursor: null, limit: 10 }) as any).page.items.map((x: any) => x.campaignId)).toEqual(['c3', 'c2', 'c1']);
    const decs: DecisionRowDto[] = [1, 3, 2].map(d => ({ recordId: `dec_${d}`, campaignId: 'c1', findingId: 'F', projectId: '1', decision: 'ACCEPT_RISK', decidedAtUtc: T(d), approvalState: 'PENDING', actorLabel: 'Actor 1', evidence: ev }));
    expect((pageDecisions(decs, { cursor: null, limit: 10 }) as any).page.items.map((x: any) => x.recordId)).toEqual(['dec_3', 'dec_2', 'dec_1']);
    const excs: ExceptionRowDto[] = [9, 2, 5].map(d => ({ exceptionId: `e${d}`, findingId: 'F', projectId: '1', acceptedAtUtc: T(1), expiresAtUtc: T(d), evidence: ev }));
    expect((pageExceptions(excs, { cursor: null, limit: 10 }) as any).page.items.map((x: any) => x.exceptionId)).toEqual(['e2', 'e5', 'e9']);
    const rems: RemediationRowDto[] = [8, 3].map(d => ({ remediationId: `m${d}`, findingId: 'F', projectId: '1', plannedForUtc: T(d), status: 'PLANNED', verification: null, evidence: ev }));
    expect((pageRemediation(rems, { cursor: null, limit: 10 }) as any).page.items.map((x: any) => x.remediationId)).toEqual(['m3', 'm8']);
    const aud: AuditRowDto[] = [1, 2, 3].map(d => ({ eventId: `evt_0000000${d}`, occurredAtUtc: T(d), kind: 'EXPORT_OPENED', outcome: 'ALLOWED', actorLabel: null, capability: 'EXPORT_EVIDENCE', subjectRef: null, reasonCode: null }));
    expect((pageAuditHistory(aud, { cursor: null, limit: 2 }) as any).page.items.map((x: any) => x.eventId)).toEqual(['evt_00000003', 'evt_00000002']);
    expect((pageAuditHistory(aud, { cursor: null, limit: 10 }, { outcome: 'DENIED' }) as any).page.items).toEqual([]);
    expect((pageAuditHistory(aud, { cursor: null, limit: 10 }, { fromUtc: T(2) }) as any).page.items).toHaveLength(2);
  });
  it('rows carry no actor identifier: the DTO types allow only pack-local labels', () => {
    const aud: AuditRowDto = { eventId: 'evt_00000001', occurredAtUtc: T(1), kind: 'X', outcome: 'ALLOWED', actorLabel: 'Actor 1', capability: null, subjectRef: null, reasonCode: null };
    expect(Object.keys(aud)).not.toContain('actor'); expect(Object.keys(aud)).not.toContain('accountId');
  });
});
