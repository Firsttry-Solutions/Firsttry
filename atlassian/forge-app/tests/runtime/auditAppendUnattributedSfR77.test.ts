// Silent-failure P1 (R77): an audit append whose attribution binding failed must say so in its result (no dead flag).
import { describe, it, expect } from 'vitest';
import { InMemoryGovernanceStore } from '../../src/domain/enterprise/decisions';
import { createAuditStore } from '../../src/infra/enterprise/auditStore';
import type { AuditAppendInput } from '../../src/domain/enterprise/auditEvent';
import type { ActorRef } from '../../src/domain/enterprise/actorRef';

const T = 'SYN_tenant_a';
const actor = { kind: 'PSEUDONYM', ref: 'ap1_0123456789abcdef' } as unknown as ActorRef;
let n = 0;
const inp = (): AuditAppendInput => ({ tenantId: T, class: 'MANDATORY', kind: 'DECISION_RECORDED', outcome: 'ALLOWED', subjectRef: 'rvw_' + 'a'.repeat(32), operationId: `op-${++n}-0000000`, occurredAtUtc: '2026-12-01T00:00:00.000Z', attribution: actor } as AuditAppendInput);
const mk = (binder: { mac(m: string): string }) => {
  const store = new InMemoryGovernanceStore();
  const kv = { list: async () => ({ keys: [], nextCursor: null }), delete: async () => undefined } as never;
  return createAuditStore({ store, kv, binder, nowMs: () => Date.parse('2026-12-01T00:00:00.000Z'), random: (k: number) => new Uint8Array(k).fill(7) });
};

describe('audit append reports UNATTRIBUTED (SF-P1)', () => {
  it('flags unattributed when the binder throws, still APPENDED', async () => {
    const r = await mk({ mac: () => { throw new Error('KEY_UNAVAILABLE'); } }).append(inp());
    expect(r.status).toBe('APPENDED');
    expect((r as { unattributed?: boolean }).unattributed).toBe(true);
  });
  it('does not flag when the binding succeeds', async () => {
    const r = await mk({ mac: () => 'a'.repeat(64) }).append(inp());
    expect(r.status).toBe('APPENDED');
    expect((r as { unattributed?: boolean }).unattributed).toBeUndefined();
  });
});
