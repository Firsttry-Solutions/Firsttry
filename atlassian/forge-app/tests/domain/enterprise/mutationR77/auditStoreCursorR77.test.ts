/**
 * R77 mutation triage: the audit page cursor must be rejected when it is non-integer, below the first retained sequence, or beyond head+1, each on its own.
 * Kills the `||`->`&&` mutant of the first cursor test (a NaN / fractional / too-low cursor was accepted).
 */
import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import { createAuditStore } from '../../../../src/infra/enterprise/auditStore';
import type { AuditAppendInput } from '../../../../src/domain/enterprise/auditEvent';

const T = 'SYN_tenant_a';
const clock = Date.parse('2026-12-01T00:00:00.000Z');
function mk() {
  const store = new InMemoryGovernanceStore();
  const kv = { list: async (prefix: string, cursor: string | null, limit: number) => { const ks = store.keys().filter((k) => k.startsWith(prefix)); const i = cursor ? Number(cursor) : 0; return { keys: ks.slice(i, i + limit), nextCursor: i + limit < ks.length ? String(i + limit) : null }; }, delete: async () => undefined };
  const audit = createAuditStore({ store, kv: kv as never, binder: { mac: (m: string) => createHmac('sha256', 's').update(m).digest('hex') }, nowMs: () => clock, random: (n) => new Uint8Array(n).fill(7) });
  return audit;
}
const inp = (i: number): AuditAppendInput => ({ tenantId: T, class: 'MANDATORY', kind: 'DECISION_RECORDED', outcome: 'ALLOWED', subjectRef: 'rvw_' + 'a'.repeat(32), operationId: `op-${i}-0000000`, occurredAtUtc: new Date(clock).toISOString(), attribution: null } as never);

describe('audit page cursor validation', () => {
  it('rejects NaN, fractional, zero/negative (below the first sequence) and beyond head+1; accepts head+1 as an empty page', async () => {
    const audit = mk();
    for (let i = 1; i <= 3; i++) expect(['APPENDED', 'REPLAY']).toContain((await audit.append(inp(i))).status);
    const first = await audit.page({ tenantId: T, limit: 10 }); if ('status' in first) throw new Error('page unavailable');
    expect(first.records.map((r) => r.seq)).toEqual([1, 2, 3]);
    for (const bad of ['abc', '1.5', '0', '-1', '5', '1e9']) expect(await audit.page({ tenantId: T, cursor: bad }), `cursor ${bad}`).toEqual({ status: 'UNAVAILABLE', code: 'CURSOR_INVALID' });
    const tail = await audit.page({ tenantId: T, cursor: '4' }); if ('status' in tail) throw new Error('head+1 must be accepted'); expect(tail.records).toEqual([]);
    const mid = await audit.page({ tenantId: T, cursor: '2' }); if ('status' in mid) throw new Error('page unavailable'); expect(mid.records.map((r) => r.seq)).toEqual([2, 3]);
  });
});
