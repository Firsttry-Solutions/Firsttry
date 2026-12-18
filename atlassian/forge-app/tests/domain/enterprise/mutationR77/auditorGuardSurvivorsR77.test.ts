/** R77 mutation triage (auditorGuard): refusal retryability, each pre-read denial on its own (the ledger is never read), and event identity per pseudonym. Synthetic ids only. */
import { describe, it, expect, vi } from 'vitest';
import { createAuditorGuard, auditorEvent, AUDITOR_GENERIC, AUDITOR_DISABLED, AUDITOR_UNAVAILABLE } from '../../../../src/resolvers/enterprise/auditorGuard';
import { NO_ACTOR } from '../../../../src/domain/enterprise/actorRef';

const SITE = '11111111-2222-3333-4444-555555555555';
const mkDeps = (o: { resolve?: unknown; read?: () => Promise<unknown[]> } = {}) => {
  const read = vi.fn(o.read ?? (async () => []));
  const deps = { auditorAccessEnabled: () => true, auditors: { read }, clock: { nowMs: () => Date.parse('2026-12-01T00:00:00.000Z') }, sealer: () => ({ seal: (m: string) => 'ab'.repeat(32) + m.length }), actors: 'resolve' in o ? { resolve: o.resolve } : { resolve: () => ({ persistable: true, storedActor: NO_ACTOR }) } } as never;
  return { deps, read };
};
const need = { evidenceClass: 'SNAPSHOTS' } as never;
const run = async (deps: never, request: unknown) => { const log = vi.spyOn(console, 'log').mockImplementation(() => undefined); try { const handler = vi.fn(async () => ({ ok: true })); const r = await createAuditorGuard({ deps, key: 'ft_x_v1', need })(request, handler); return { r, handler, log: log.mock.calls.map((c) => String(c[0])) }; } finally { log.mockRestore(); } };

describe('auditor refusals', () => {
  it('only the unavailable refusal is retryable', () => { expect(AUDITOR_GENERIC.retryable).toBe(false); expect(AUDITOR_DISABLED.retryable).toBe(false); expect(AUDITOR_UNAVAILABLE.retryable).toBe(true); });
});
describe('auditor guard denies before any ledger read', () => {
  it('no account id with a valid installation, and an account id with no installation, are each the generic refusal', async () => {
    for (const ctx of [{ cloudId: SITE }, { accountId: 'SYN_auditor' }]) {
      const { deps, read } = mkDeps(); const { r, handler, log } = await run(deps, { context: ctx });
      expect(r, JSON.stringify(ctx)).toBe(AUDITOR_GENERIC); expect(read).not.toHaveBeenCalled(); expect(handler).not.toHaveBeenCalled(); expect(log.join('')).toContain('NO_VERIFIED_IDENTITY_OR_TENANT');
    }
  });
  it('an actor resolution that is missing or not persistable is the generic refusal and the ledger is not read', async () => {
    for (const o of [{ resolve: undefined }, { resolve: () => null }, { resolve: () => ({ persistable: false, storedActor: NO_ACTOR }) }, { resolve: () => ({ persistable: 'yes', storedActor: NO_ACTOR }) }]) {
      const { deps, read } = mkDeps(o as never); const { r, handler, log } = await run(deps, { context: { accountId: 'SYN_auditor', cloudId: SITE } });
      expect(r, JSON.stringify(Object.keys(o))).toBe(AUDITOR_GENERIC); expect(read).not.toHaveBeenCalled(); expect(handler).not.toHaveBeenCalled(); expect(log.join('')).toContain('IDENTITY_NOT_PERSISTABLE');
    }
  });
  it('a persistable identity with no grant reads the ledger once and gets the generic refusal', async () => {
    const { deps, read } = mkDeps(); const { r, handler } = await run(deps, { context: { accountId: 'SYN_auditor', cloudId: SITE } });
    expect(r).toBe(AUDITOR_GENERIC); expect(read).toHaveBeenCalledTimes(1); expect(handler).not.toHaveBeenCalled();
  });
});
describe('auditorEvent identity', () => {
  it('different pseudonyms and the no-actor case produce different event ids; the same input is stable', () => {
    const { deps } = mkDeps();
    const id = (a: unknown) => auditorEvent(deps, 'AUDITOR_ACCESS_USED', 'k', 'ALLOWED', a as never, null, 'ag_1').eventId;
    const A = { kind: 'PSEUDONYM', ref: 'ap1_0123456789abcdef' }, B = { kind: 'PSEUDONYM', ref: 'ap1_fedcba9876543210' };
    expect(new Set([id(A), id(B), id(NO_ACTOR)]).size).toBe(3); expect(id(A)).toBe(id(A));
  });
});
