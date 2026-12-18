// Silent-failure P1 (R77): audit store outcomes (clearIntent, pending count, headAsOf, scrubAttribution, withMandatoryAudit).
import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import { InMemoryGovernanceStore } from '../../src/domain/enterprise/decisions';
import type { StoreWrite, TransactResult } from '../../src/domain/enterprise/decisions/ports';
import { createAuditStore } from '../../src/infra/enterprise/auditStore';
import { withMandatoryAudit } from '../../src/infra/enterprise/auditCallSite';
import { auditEventKey, auditHeadKey, auditLinkKey, AUDIT_PENDING_PREFIX } from '../../src/domain/enterprise/storageKeys';
import type { AuditAppendInput } from '../../src/domain/enterprise/auditEvent';
import type { ActorRef } from '../../src/domain/enterprise/actorRef';

class Store extends InMemoryGovernanceStore {
  failKey: RegExp | null = null;
  async transact(w: readonly StoreWrite[]): Promise<TransactResult> {
    if (this.failKey && w.some((x) => this.failKey!.test(x.key))) throw new Error('STORAGE_DOWN');
    return super.transact(w);
  }
  put(key: string, value: string): void { const c = (this as unknown as { cells: Map<string, { value: string; version: number }> }).cells; c.set(key, { value, version: (c.get(key)?.version ?? 0) + 1 }); }
}
const T = 'SYN_tenant_a';
const NOW = Date.parse('2026-12-01T00:00:00.000Z');
let n = 0;
const inp = (o: Partial<AuditAppendInput> = {}): AuditAppendInput => ({ tenantId: T, class: 'MANDATORY', kind: 'DECISION_RECORDED', outcome: 'ALLOWED', subjectRef: 'rvw_' + 'a'.repeat(32), operationId: `op-${++n}-0000000`, occurredAtUtc: new Date(NOW).toISOString(), ...o });
function mk(opts: { kvDeleteThrows?: boolean; kvListThrows?: boolean } = {}) {
  const store = new Store();
  const kv = {
    list: async (prefix: string, cursor: string | null, limit: number) => { if (opts.kvListThrows) throw new Error('LIST_DOWN'); const ks = store.keys().filter((k: string) => k.startsWith(prefix)); const i = cursor ? Number(cursor) : 0; return { keys: ks.slice(i, i + limit), nextCursor: i + limit < ks.length ? String(i + limit) : null }; },
    delete: async (k: string) => { if (opts.kvDeleteThrows) throw new Error('DELETE_DOWN'); (store as unknown as { cells: Map<string, unknown> }).cells.delete(k); },
  } as never;
  const audit = createAuditStore({ store, kv, binder: { mac: (m: string) => createHmac('sha256', 's').update(m).digest('hex') }, nowMs: () => NOW, random: (k: number) => new Uint8Array(k).fill(7) });
  return { store, audit };
}
const pendingKeys = (s: Store) => s.keys().filter((k: string) => k.startsWith(AUDIT_PENDING_PREFIX));

describe('audit store silent failures (SF-P1)', () => {
  it('clearIntent reports INTENT_NOT_CLEARED instead of returning void', async () => {
    const { audit } = mk({ kvDeleteThrows: true });
    expect(await audit.clearIntent(inp())).toEqual({ ok: false, code: 'INTENT_NOT_CLEARED' });
    expect(await mk().audit.clearIntent(inp())).toEqual({ ok: true });
  });

  it('withMandatoryAudit keeps the intent when the FAILED event could not be persisted (reconcile will record it)', async () => {
    const { audit, store } = mk();
    store.failKey = new RegExp(auditHeadKey().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));   // appends fail, intents (other keys) succeed
    await expect(withMandatoryAudit(audit, { tenantId: T, kind: 'DECISION_RECORDED', subjectRef: 'rvw_' + 'a'.repeat(32), operationId: `op-${++n}-0000000`, occurredAtUtc: new Date(NOW).toISOString() } as never, async () => { throw new Error('MUTATION_BOOM'); })).rejects.toThrow('MUTATION_BOOM');
    expect(pendingKeys(store).length).toBe(1);
  });

  it('withMandatoryAudit still clears the intent when the FAILED event is persisted', async () => {
    const { audit, store } = mk();
    await expect(withMandatoryAudit(audit, { tenantId: T, kind: 'DECISION_RECORDED', subjectRef: 'rvw_' + 'a'.repeat(32), operationId: `op-${++n}-0000000`, occurredAtUtc: new Date(NOW).toISOString() } as never, async () => { throw new Error('MUTATION_BOOM'); })).rejects.toThrow('MUTATION_BOOM');
    expect(pendingKeys(store).length).toBe(0);
  });

  it('pending count is null (unknown) when the listing fails, a number otherwise', async () => {
    expect(await mk({ kvListThrows: true }).audit.pendingCountOrNull()).toBeNull();
    expect(await mk({ kvListThrows: true }).audit.pendingCountOrNull({ excludeKinds: ['X'] })).toBeNull();
    expect(await mk().audit.pendingCountOrNull()).toBe(0);
  });

  it('scrubAttribution reports unparseable link cells as unreadable instead of skipping them silently', async () => {
    const { audit, store } = mk();
    const actor = { kind: 'PSEUDONYM', ref: 'ap1_0123456789abcdef' } as unknown as ActorRef;
    const a = await audit.append(inp({ attribution: actor } as never)); if (a.status !== 'APPENDED') throw new Error('append');
    store.put(auditLinkKey(a.eventId), '{not json');
    const r = await audit.scrubAttribution(T, null, 'erasure-test-op-0001');
    expect(r.unreadable).toBe(1);
    expect(r.links).toBe(0);
  });

  it('scrubAttribution result has no unreadable field when every cell parses', async () => {
    const r = await mk().audit.scrubAttribution(T, null, 'erasure-test-op-0002');
    expect(r).toEqual({ links: 0, pending: 0, conflicts: 0 });
  });
});

describe('audit store entry read (SF-P2)', () => {
  it('a replayed operation whose stored event is unreadable is MARKER_EVENT_UNREADABLE, a missing one stays MARKER_WITHOUT_EVENT', async () => {
    const { audit, store } = mk(); const i = inp();
    const first: any = await audit.append(i); expect(first.status).toBe('APPENDED');
    expect((await audit.append(i) as any).status).toBe('REPLAY');
    store.put(auditEventKey(first.seq), '{not json');
    expect(await audit.append(i)).toMatchObject({ status: 'UNAVAILABLE', code: 'MARKER_EVENT_UNREADABLE' });
    (store as unknown as { cells: Map<string, unknown> }).cells.delete(auditEventKey(first.seq));
    expect(await audit.append(i)).toMatchObject({ status: 'UNAVAILABLE', code: 'MARKER_WITHOUT_EVENT' });
  });
});
