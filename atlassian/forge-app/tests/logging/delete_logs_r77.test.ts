/**
 * LMR-01: the deletion tool's operational log never carries the confirmation token, the administrator account id, the tenant key, or any administrator-binding
 * reference (the former tokenRef / storedRef / fingerprintRef 8-hex prefixes), on preview, a wrong confirmation, a stale confirmation and a completed deletion.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({ fake: null as any, backing: new Map<string, unknown>(), legacy: new Map<string, unknown>() }));
const backing = state.backing;
const legacy = { set: (k: string, v: unknown) => { state.backing.set(k, v); state.fake.track(k); }, has: (k: string) => state.backing.has(k), get: (k: string) => state.backing.get(k), delete: (k: string) => state.backing.delete(k), clear: () => undefined };   // the legacy chain record is read and deleted through KVS now
vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.backing.get(k), set: async (k: string, v: unknown) => { state.backing.set(k, v); }, delete: async (k: string) => { state.backing.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: state.fake.Filter, FilterConditions: state.fake.FilterConditions };
});
vi.mock('@forge/api', () => ({
  storage: { get: vi.fn(async (k: string) => state.legacy.get(k)), set: vi.fn(async (k: string, v: unknown) => { state.legacy.set(k, v); }), delete: vi.fn(async (k: string) => { state.legacy.delete(k); }) },
}));

import { SNAPSHOT_KEY_PREFIX } from '../../src/infra/retention';
import { handler as del, DELETE_TOKEN_KEY, DELETE_JOB_KEY, POINTER_KEYS, FINGERPRINT_MAX_PAGES } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { acquireLock } from '../../src/infra/kvlock';
import { CHAIN_ENTRY_PREFIX, CHAIN_HEAD_KEY } from '../../src/governance/hashChain';

const NOW = Date.UTC(2026, 12 - 1, 4, 3, 40, 0);
const key = (ms: number) => `${SNAPSHOT_KEY_PREFIX}${ms}`;
const TENANT = 'aaaaaaaa-1111-2222-3333-444444444444', ADMIN = 'admin-account-9f8e7d';
const A = { cloudId: TENANT, accountId: ADMIN };
const call = (p: any, ctx: any = A) => del({ payload: p, context: ctx });
const put = (k: string, v: unknown = { v: 1 }) => { backing.set(k, v); state.fake.track(k); };
const seed = () => { for (let i = 0; i < 3; i++) { put(key(NOW - i * 1000)); put(`${CHAIN_ENTRY_PREFIX}${String(i).padStart(10, '0')}`, { chainIndex: i, snapshotKey: key(NOW - i * 1000) }); } put('ft:snapshot:last:v1', { snapshotId: key(NOW) }); put(CHAIN_HEAD_KEY, { lastIndex: 2, lastHash: 'h' }); };
const lines: string[] = [];
beforeEach(() => {
  backing.clear(); legacy.clear(); state.fake.reset(); lines.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW));
  for (const m of ['log', 'warn', 'error', 'info'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { lines.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('deletion tool log hygiene', () => {
  it('preview, wrong-token confirm, stale confirm and a completed deletion log no token, account id, tenant key or binding reference', async () => {
    seed();
    const p: any = await call({ action: 'PREVIEW' }); const token: string = p.confirmationToken; expect(token).toMatch(/^[0-9a-f]{16,}$/);
    await call({ action: 'CONFIRM', confirmationToken: 'f'.repeat(32), typedConfirmation: 'DELETE' });         // wrong token
    put(key(NOW + 5000)); await call({ action: 'CONFIRM', confirmationToken: token, typedConfirmation: 'DELETE' });   // stale dataset
    const p2: any = await call({ action: 'PREVIEW' }); const r: any = await call({ action: 'CONFIRM', confirmationToken: p2.confirmationToken, typedConfirmation: 'DELETE' });
    expect(r.ok).toBe(true);
    const out = lines.join('\n');
    expect(lines.length).toBeGreaterThan(0);
    for (const bad of [token, p2.confirmationToken, 'f'.repeat(32), ADMIN, TENANT]) expect(out).not.toContain(bad);
    expect(out).not.toMatch(/tokenRef|storedRef|fingerprintRef|storedFingerprintRef|tokenHash|bindHash/);
    // every FT_DELETE_CALL line is one allowlisted JSON line
    const calls = lines.filter((l) => l.includes('FT_DELETE_CALL'));
    expect(calls.length).toBeGreaterThanOrEqual(4);
    for (const l of calls) { const o = JSON.parse(l.slice(l.indexOf('{'))); expect(o.event).toBe('FT_DELETE_CALL'); expect(Object.keys(o).every((k) => ['event', 'level', 'action', 'ok', 'status', 'reasonCode', 'deleted', 'remaining', 'snapshots', 'swapShape', 'expireMetaReturned', 'dropped'].includes(k)), l).toBe(true); }
  });
});
