/** R77 mutation triage (auditStore): killing tests for pending-intent attribution, conflict code, headAsOf validation, grace boundary and attribution counts. Synthetic ids only. */
import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { InMemoryGovernanceStore } from '../../../../src/domain/enterprise/decisions';
import type { StoreWrite, TransactResult } from '../../../../src/domain/enterprise/decisions/ports';
import { createAuditStore, AUDIT_PENDING_GRACE_MS } from '../../../../src/infra/enterprise/auditStore';
import { auditLinkKey } from '../../../../src/domain/enterprise/storageKeys';
import type { AuditAppendInput } from '../../../../src/domain/enterprise/auditEvent';

class Store extends InMemoryGovernanceStore {
  forceConflict = false;
  async transact(w: readonly StoreWrite[]): Promise<TransactResult> { if (this.forceConflict) return { status: 'CONFLICT' } as unknown as TransactResult; return super.transact(w); }
  del(key: string): void { (this as unknown as { cells: Map<string, unknown> }).cells.delete(key); }
  put(key: string, value: string): void { const c = (this as unknown as { cells: Map<string, { value: string; version: number }> }).cells; c.set(key, { value, version: (c.get(key)?.version ?? 0) + 1 }); }
}
const T = 'SYN_tenant_a', REF = 'ap1_0123456789abcdef', REF2 = 'ap1_fedcba9876543210';
let clock = Date.parse('2026-12-01T00:00:00.000Z'), n = 0;
function mk() {
  const store = new Store();
  const kv = { list: async (prefix: string, cursor: string | null, limit: number) => { const ks = store.keys().filter((k) => k.startsWith(prefix)); const i = cursor ? Number(cursor) : 0; return { keys: ks.slice(i, i + limit), nextCursor: i + limit < ks.length ? String(i + limit) : null }; }, delete: async (k: string) => { store.del(k); } };
  const audit = createAuditStore({ store, kv, binder: { mac: (m: string) => createHmac('sha256', 's').update(m).digest('hex') }, nowMs: () => clock, random: (k: number) => new Uint8Array(k).fill(7) });
  return { store, audit };
}
const inp = (o: Partial<AuditAppendInput> = {}): AuditAppendInput => ({ tenantId: T, class: 'MANDATORY', kind: 'DECISION_RECORDED', outcome: 'ALLOWED', subjectRef: 'rvw_' + 'a'.repeat(32), operationId: `op-${++n}-0000000`, occurredAtUtc: new Date(clock).toISOString(), ...o });
const actor = (ref: string) => ({ kind: 'PSEUDONYM', ref }) as never;

describe('auditStore pending intents and attribution counts', () => {
  it('a pending intent records the PSEUDONYM actor and only that kind; countAttribution filters by ref and null counts all', async () => {
    const { audit } = mk();
    expect(await audit.beginIntent(inp({ attribution: actor(REF) }))).toEqual({ ok: true });
    expect(await audit.beginIntent(inp({ attribution: actor(REF2) }))).toEqual({ ok: true });
    expect(await audit.beginIntent(inp({ attribution: null }))).toEqual({ ok: true });
    expect(await audit.countAttribution(REF)).toMatchObject({ pending: 1, links: 0, unreadable: 0 });
    expect(await audit.countAttribution(REF2)).toMatchObject({ pending: 1 });
    expect(await audit.countAttribution(null)).toMatchObject({ pending: 2 });
    const pop = await audit.attributionPopulation();
    expect(pop.complete).toBe(true); expect(pop.unreadable).toBe(0); expect([...pop.byRef.entries()].sort()).toEqual([[REF, 1], [REF2, 1]]);
  });
  it('links are counted per ref, a tombstone-free population is complete, and an unparsable link is counted as unreadable (population incomplete)', async () => {
    const { audit, store } = mk();
    expect((await audit.append(inp({ attribution: actor(REF) }))).status).toBe('APPENDED');
    expect((await audit.append(inp({ attribution: actor(REF2) }))).status).toBe('APPENDED');
    expect(await audit.countAttribution(REF)).toMatchObject({ links: 1 }); expect(await audit.countAttribution(null)).toMatchObject({ links: 2 });
    let pop = await audit.attributionPopulation(); expect(pop.complete).toBe(true); expect(pop.byRef.get(REF)).toBe(1); expect(pop.byRef.get(REF2)).toBe(1);
    store.put(auditLinkKey('evt_' + 'f'.repeat(32)), '{"not":"a link"}');
    pop = await audit.attributionPopulation(); expect(pop.unreadable).toBe(1); expect(pop.complete).toBe(false); expect(pop.byRef.get(REF)).toBe(1);
    expect(await audit.countAttribution(null)).toMatchObject({ links: 2, unreadable: 1 });
  });
  it('a conflicting intent whose pending cell and marker are both absent is INTENT_CONFLICT (not ok)', async () => {
    const { audit, store } = mk(); store.forceConflict = true;
    expect(await audit.beginIntent(inp())).toEqual({ ok: false, code: 'INTENT_CONFLICT' });
  });
  it('pendingCountOrNull with no options counts all pending; with excludeKinds it excludes only those kinds', async () => {
    const { audit } = mk();
    await audit.beginIntent(inp({ kind: 'DECISION_RECORDED' })); await audit.beginIntent(inp({ kind: 'GRANT_ISSUED' }));
    expect(await audit.pendingCountOrNull()).toBe(2);
    expect(await audit.pendingCountOrNull({ excludeKinds: [] })).toBe(2);
    expect(await audit.pendingCountOrNull({ excludeKinds: ['GRANT_ISSUED'] })).toBe(1);
  });
});
describe('auditStore headAsOf and reconcile boundary', () => {
  it('headAsOf returns null for an unparsable end instant on a non-empty chain', async () => {
    const { audit } = mk(); await audit.append(inp());
    expect(await audit.headAsOf('not-a-date')).toBeNull();
    expect(await audit.headAsOf(new Date(clock).toISOString())).toMatchObject({ seq: 1, count: 1 });
  });
  it('reconcile treats an intent exactly AUDIT_PENDING_GRACE_MS old as expired (appended) and one a millisecond younger as still pending', async () => {
    const a = mk(); const t0 = clock;
    await a.audit.beginIntent(inp({ occurredAtUtc: new Date(t0).toISOString() }));
    clock = t0 + AUDIT_PENDING_GRACE_MS - 1; expect(await a.audit.reconcile(T)).toMatchObject({ appended: 0, pending: 1 });
    clock = t0 + AUDIT_PENDING_GRACE_MS; expect(await a.audit.reconcile(T)).toMatchObject({ appended: 1, pending: 0 });
    clock = t0;
  });
});
