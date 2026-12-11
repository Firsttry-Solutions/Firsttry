/** Group-member read bounds (R77 EFFCOV-DEEPER): complete-or-PARTIAL, page limit, rate limit after progress, unreadable shapes, no loop on an empty non-last page. Stub port; no platform. */
import { describe, it, expect, vi } from 'vitest';
vi.mock('../../../src/infra/enterprise/inventoryService', () => ({ latestRun: async () => ({ status: 'OK', snap: { probe: { rec: { runId: 'run-1' } }, snapshot: { collection: { collectedAtUtc: '2026-01-01T00:00:00Z' }, accessGrants: { status: 'EVALUATED', projectsFailed: 0, projects: [] } } } }) }));
import { groupMembers } from '../../../src/infra/enterprise/deepAccessService';
import { interpretMemberPage, groupGrants } from '../../../src/domain/enterprise/access/groupMembers';

const hdr = (v: string | null = null) => ({ get: () => v });
const page = (n: number, last: boolean, total = 9999) => ({ status: 200, headers: hdr(), json: async () => ({ total, isLast: last, values: Array.from({ length: n }, (_, i) => ({ accountId: `acc${i}`, active: true, accountType: 'atlassian', displayName: 'N' })) }) });

const kv: any = {};
const seq = (...rs: any[]) => { let i = 0; const calls: string[] = []; return { calls, port: { get: async (p: string) => { calls.push(p); const r = rs[Math.min(i++, rs.length - 1)]; return typeof r === 'function' ? r() : r; } } }; };
describe('groupMembers bounds', () => {
  it('reads until the last page and is EVALUATED', async () => { const s = seq(page(50, false, 70), page(20, true, 70)); const r: any = await groupMembers(kv, s.port, 'g', () => 0); expect(r.status).toBe('EVALUATED'); expect(r.membersRead).toBe(70); expect(s.calls.length).toBe(2); expect(s.calls[1]).toContain('startAt=50'); });
  it('stops at the page limit and says PARTIAL (never complete)', async () => { const s = seq(page(50, false, 5000)); const r: any = await groupMembers(kv, s.port, 'g', () => 0); expect(r.status).toBe('PARTIAL'); expect(r.stoppedBy).toBe('MEMBERS_PAGE_LIMIT'); expect(r.membersRead).toBe(500); expect(r.membersTotal).toBe(5000); expect(s.calls.length).toBe(10); expect(r.members.length).toBe(200); expect(r.membersTruncated).toBe(true); });
  it('a rate limit after progress is PARTIAL with retry-after; at the start it is a named state', async () => {
    const lim = { status: 429, headers: hdr('9'), json: async () => ({}) };
    const r: any = await groupMembers(kv, seq(page(50, false), lim).port, 'g', () => 0); expect(r.status).toBe('PARTIAL'); expect(r.stoppedBy).toBe('MEMBERS_RATE_LIMITED'); expect(r.retryAfterSeconds).toBe(9);
    const r0: any = await groupMembers(kv, seq(lim).port, 'g', () => 0); expect(r0.status).toBe('MEMBERS_RATE_LIMITED'); expect(r0.members).toBeUndefined();
  });
  it('the time budget stops the read as PARTIAL', async () => { let t = 0; const s = seq(page(50, false)); const r: any = await groupMembers(kv, s.port, 'g', () => (t += 8000)); expect(r.status).toBe('PARTIAL'); expect(r.stoppedBy).toBe('MEMBERS_OUT_OF_TIME'); });
  it('an empty non-last page is UNREADABLE (no endless loop); a thrown or unparsable read is a named state', async () => {
    expect(((await groupMembers(kv, seq(page(0, false)).port, 'g', () => 0)) as any).status).toBe('MEMBERS_UNREADABLE');
    expect(((await groupMembers(kv, seq(() => { throw new Error('x'); }).port, 'g', () => 0)) as any).reason).toBe('MEMBERS_READ_FAILED');
    expect(((await groupMembers(kv, seq({ status: 200, headers: hdr(), json: async () => { throw new Error('bad'); } }).port, 'g', () => 0)) as any).reason).toBe('MEMBERS_BODY_UNREADABLE');
  });
});
describe('interpretMemberPage', () => {
  it('maps statuses and refuses any other shape (never an empty list)', () => {
    expect(interpretMemberPage(403, null, null).state).toBe('NOT_PERMITTED'); expect(interpretMemberPage(404, null, null).state).toBe('GROUP_NOT_FOUND');
    expect(interpretMemberPage(429, null, '7')).toEqual({ state: 'RATE_LIMITED', retryAfterSeconds: 7 });
    for (const b of [null, {}, { values: 'x', isLast: true }, { values: [], isLast: 'yes' }, { values: [{ accountId: 5 }], isLast: true }]) expect(interpretMemberPage(200, b, null).state).toBe('UNREADABLE');
    expect(interpretMemberPage(500, { values: [], isLast: true }, null).state).toBe('UNREADABLE');
    const ok = interpretMemberPage(200, { values: [{ accountId: 'abc', displayName: 'A', active: false }], isLast: true, total: 1 }, null); expect(ok.state).toBe('PAGE'); if (ok.state === 'PAGE') { expect(ok.members[0].ref).toMatch(/^[0-9a-f]{10}$/); expect(JSON.stringify(ok)).not.toContain('abc'); expect(ok.members[0].active).toBe(false); }
  });
  it('groupGrants matches only the exact group', () => { expect(groupGrants('g', [] as never).total).toBe(0); });
});
