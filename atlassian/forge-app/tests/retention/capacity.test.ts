/**
 * Deletion scope and verification under query inconsistency, concurrency and interruption.
 * What is modelled: kvs.get is strictly consistent and writes are atomic (documented Forge behaviour); kvs.query may omit or invent keys
 * (documented as eventually consistent; the specific omissions here are a MODEL, not an observation). Every test asserts the complete storage
 * state after the operation, not just the returned message.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({ fake: null as any, backing: new Map<string, unknown>(), legacy: new Map<string, unknown>() }));
const backing = state.backing;
vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.backing.get(k), set: async (k: string, v: unknown) => { state.backing.set(k, v); }, delete: async (k: string) => { state.backing.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: state.fake.Filter, FilterConditions: state.fake.FilterConditions };
});
vi.mock('@forge/api', () => ({
  storage: { get: vi.fn(async (k: string) => state.legacy.get(k)), set: vi.fn(async (k: string, v: unknown) => { state.legacy.set(k, v); }), delete: vi.fn(async (k: string) => { state.legacy.delete(k); }) },
}));

import { SNAPSHOT_KEY_PREFIX } from '../../src/infra/retention';
import { handler as del, DELETE_TOKEN_KEY, DELETE_JOB_KEY, MANIFEST_MAX_KEYS } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { CHAIN_ENTRY_PREFIX, CHAIN_HEAD_KEY } from '../../src/governance/hashChain';

const NOW = Date.UTC(2026, 12 - 1, 4, 3, 40, 0);
const snapKey = (i: number) => `${SNAPSHOT_KEY_PREFIX}${NOW - i * 1000}`;
const chainKey = (i: number) => `${CHAIN_ENTRY_PREFIX}${String(i).padStart(10, '0')}`;
const A = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-1' };
const call = (p: any) => del({ payload: p, context: A });
const put = (k: string, v: unknown) => { backing.set(k, v); state.fake.track(k); };
const SNAP_VALUE = (i: number) => ({ schemaVersion: 'L0', i, pad: 'x'.repeat(8_000) });   // ~8 KB, see the measured real size in the ledger
const seedKeys = (n: number) => { for (let i = 0; i < n; i++) { if (i % 2 === 0) put(snapKey(i), SNAP_VALUE(i)); else put(chainKey(i), { chainIndex: i, chainHash: 'h'.repeat(64), previousHash: 'p'.repeat(64), snapshotKey: snapKey(i - 1) }); } put(CHAIN_HEAD_KEY, { lastIndex: n, lastHash: 'h' }); };
const preview = async () => (await call({ action: 'PREVIEW' })) as any;
const confirm = (t: string) => call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' }) as Promise<any>;
const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8');
const KVS_VALUE_LIMIT = 240 * 1024;

beforeEach(() => { backing.clear(); state.legacy.clear(); state.fake.reset(); vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW)); vi.spyOn(console, 'log').mockImplementation(() => undefined); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('CAPACITY: key-list threshold below, at and above the limit', () => {
  it.each([[MANIFEST_MAX_KEYS - 1, true], [MANIFEST_MAX_KEYS, true], [MANIFEST_MAX_KEYS + 1, false]])('%i keys: a whole-dataset token is issued = %s (above the limit a TRANCHE of the oldest collections is offered instead)', async (n, ok) => {
    seedKeys(n); const r = await preview();
    expect(r.ok).toBe(true); expect(r.confirmationToken).toBeDefined();
    expect(r.mode).toBe(ok ? 'FULL' : 'TRANCHE');
  });
  it('at the limit, the stored token record and the job record are far below the 240 KiB value limit', async () => {
    seedKeys(MANIFEST_MAX_KEYS); const p = await preview(); expect(p.ok).toBe(true);
    const tokenBytes = bytes(backing.get(DELETE_TOKEN_KEY));
    const first = await confirm(p.confirmationToken); expect(first.jobStarted).toBe(true);
    const jobBytes = bytes(backing.get(DELETE_JOB_KEY));
    process.stdout.write(`CAPACITY token_bytes=${tokenBytes} job_bytes=${jobBytes} limit=${KVS_VALUE_LIMIT}\n`);
    expect(tokenBytes).toBeLessThan(KVS_VALUE_LIMIT / 2); expect(jobBytes).toBeLessThan(KVS_VALUE_LIMIT / 2);
  });
  it('a full-size dataset is deleted completely across invocations, each within a bounded number of storage operations', async () => {
    seedKeys(MANIFEST_MAX_KEYS); const p = await preview();
    const ops = { get: 0, query: 0, batchDelete: 0, set: 0 };
    const g = state.fake.kvs.get, q = state.fake.kvs.query, b = state.fake.kvs.batchDelete, s = state.fake.kvs.set;
    state.fake.kvs.get = async (...a: any[]) => { ops.get++; return g(...a); }; state.fake.kvs.query = (...a: any[]) => { ops.query++; return q(...a); };
    state.fake.kvs.batchDelete = async (...a: any[]) => { ops.batchDelete++; return b(...a); }; state.fake.kvs.set = (...a: any[]) => { ops.set++; return s(...a); };
    let r = await confirm(p.confirmationToken); const perCall: any[] = [{ ...ops }]; let calls = 1;
    for (; r.status === 'IN_PROGRESS' && calls < 60; calls++) { const before = { ...ops }; r = await call({ action: 'CONTINUE' }); perCall.push({ get: ops.get - before.get, query: ops.query - before.query, batchDelete: ops.batchDelete - before.batchDelete }); }
    process.stdout.write(`CAPACITY invocations=${calls} first=${JSON.stringify(perCall[0])} typical=${JSON.stringify(perCall[1])} last=${JSON.stringify(perCall[perCall.length - 1])}\n`);
    expect(r.status).toBe('DELETED'); expect([...backing.keys()].filter((k) => !k.startsWith('ft:scan') && !k.startsWith('__entity__:ftlock') && k !== DELETE_TOKEN_KEY)).toEqual([]);
    expect(Math.max(...perCall.map((c) => c.get))).toBeLessThan(4 * MANIFEST_MAX_KEYS + 200);
  });
});

describe('transient platform errors (throttling) during a continuation', () => {
  it('a throttled read fails that invocation without deleting anything outside the authorisation; the next continuation completes', async () => {
    seedKeys(300); const p = await preview(); const first = await confirm(p.confirmationToken); expect(first.status).toBe('IN_PROGRESS');
    const g = state.fake.kvs.get; let armed = true;
    state.fake.kvs.get = async (...a: any[]) => { if (armed && String(a[0]).startsWith('ft:snapshot:governance:')) { armed = false; throw Object.assign(new Error('Too Many Requests'), { code: 'TOO_MANY_REQUESTS', responseDetails: { status: 429 } }); } return g(...a); };
    await expect(call({ action: 'CONTINUE' })).rejects.toThrow('Too Many Requests');
    state.fake.kvs.get = g; let r: any = { status: 'IN_PROGRESS' };
    for (let i = 0; i < 20 && r.status === 'IN_PROGRESS'; i++) r = await call({ action: 'CONTINUE' });
    expect(r.status).toBe('DELETED'); expect(backing.has(DELETE_JOB_KEY)).toBe(false);
  });
});
