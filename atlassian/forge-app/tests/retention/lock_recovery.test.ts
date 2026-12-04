/**
 * Deletion scope and verification under query inconsistency, concurrency and interruption.
 * What is modelled: kvs.get is strictly consistent and writes are atomic (documented Forge behaviour); kvs.query may omit or invent keys
 * (documented as eventually consistent; the specific omissions here are a MODEL, not an observation). Every test asserts the complete storage
 * state after the operation, not just the returned message.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const state = vi.hoisted(() => ({ fake: null as any, backing: new Map<string, unknown>(), legacy: new Map<string, unknown>(), noLock: false }));
const backing = state.backing;
vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.backing.get(k), set: async (k: string, v: unknown) => { state.backing.set(k, v); }, delete: async (k: string) => { state.backing.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x } };
});
vi.mock('@forge/api', () => ({
  storage: { get: vi.fn(async (k: string) => state.legacy.get(k)), set: vi.fn(async (k: string, v: unknown) => { state.legacy.set(k, v); }), delete: vi.fn(async (k: string) => { state.legacy.delete(k); }) },
}));

vi.mock('../../src/infra/kvlock', async (orig) => {
  const m: any = await orig();
  return { ...m, acquireLock: async (p: string) => (state.noLock ? { acquired: true, owner: 'x' } : m.acquireLock(p)), releaseLock: async (o: string) => (state.noLock ? true : m.releaseLock(o)) };
});
import { SNAPSHOT_KEY_PREFIX } from '../../src/infra/retention';
import { acquireLock, releaseLock, SCAN_LOCK_KEY, LOCK_TTL_SECONDS } from '../../src/infra/kvlock';
import { handler as del, DELETE_TOKEN_KEY, DELETE_JOB_KEY } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { CHAIN_ENTRY_PREFIX, CHAIN_HEAD_KEY } from '../../src/governance/hashChain';

const NOW = Date.UTC(2026, 12 - 1, 4, 3, 40, 0);
const snapKey = (i: number) => `${SNAPSHOT_KEY_PREFIX}${NOW - i * 1000}`;
const chainKey = (i: number) => `${CHAIN_ENTRY_PREFIX}${String(i).padStart(10, '0')}`;
const call = (p: any) => del({ payload: p, context: { accountId: 'admin-1' } });
const put = (k: string, v: unknown) => { backing.set(k, v); state.fake.track(k); };
const seed = (n: number) => { for (let i = 0; i < n; i++) { put(snapKey(i), { i }); put(chainKey(i), { chainIndex: i }); } put(CHAIN_HEAD_KEY, { lastIndex: n - 1, lastHash: 'h' }); put('ft:unrelated', { keep: 1 }); };
const confirm = (t: string) => call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' }) as Promise<any>;
const live = () => [...backing.keys()].filter((k) => !k.startsWith('ft:scan') && k !== DELETE_TOKEN_KEY && k !== DELETE_JOB_KEY && !k.startsWith('ft:delete:progress'));
beforeEach(() => { backing.clear(); state.legacy.clear(); state.fake.reset(); state.noLock = false; vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW)); vi.spyOn(console, 'log').mockImplementation(() => undefined); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('lock: record, ownership, release and recovery (local model; the platform is the arbiter)', () => {
  it('the lock is one create-if-absent record with a 120 second TTL, owner token and purpose, and no account id', async () => {
    const l: any = await acquireLock('delete'); expect(l.acquired).toBe(true);
    const rec: any = backing.get(SCAN_LOCK_KEY); expect(Object.keys(rec).sort()).toEqual(['acquiredMs', 'owner', 'purpose']);
    const set = state.fake.calls.set.find((c: any) => c.key === SCAN_LOCK_KEY); expect(set.options).toMatchObject({ keyPolicy: 'FAIL_IF_EXISTS', ttl: { unit: 'SECONDS', value: LOCK_TTL_SECONDS } });
    expect(LOCK_TTL_SECONDS).toBe(120);
  });
  it('a holder that terminates without releasing blocks deletion and preview (fail closed, with a message) until the record is removed; then everything works', async () => {
    seed(3); const l: any = await acquireLock('collect');            // the holder is "killed": nobody releases
    const r: any = await call({ action: 'PREVIEW' }); expect(r.ok).toBe(false); expect(r.reasonCode).toBe('OPERATION_IN_PROGRESS');
    expect(live().length).toBeGreaterThan(0);
    backing.delete(SCAN_LOCK_KEY); state.fake.forget(SCAN_LOCK_KEY); void l;           // the platform physically removes the expired record
    const p: any = await call({ action: 'PREVIEW' }); expect(p.ok).toBe(true);
    expect((await confirm(p.confirmationToken)).status).toBe('DELETED');
  });
  it('a failed release leaves the lock to its TTL: it is never force-deleted by another caller', async () => {
    state.fake.failDelete.add(SCAN_LOCK_KEY);
    const l: any = await acquireLock('x'); expect(await releaseLock(l.owner)).toBe(false);
    expect(backing.has(SCAN_LOCK_KEY)).toBe(true); expect((await acquireLock('y') as any).acquired).toBe(false);
  });
  it('a stale holder (its record expired and was removed, a new holder acquired) cannot release the new holder\'s lock', async () => {
    const a: any = await acquireLock('a'); backing.delete(SCAN_LOCK_KEY); state.fake.forget(SCAN_LOCK_KEY);
    const b: any = await acquireLock('b'); expect(b.acquired).toBe(true);
    expect(await releaseLock(a.owner)).toBe(false); expect((backing.get(SCAN_LOCK_KEY) as any).owner).toBe(b.owner);
  });
  it('concurrent recovery after the record is gone: exactly one of many simultaneous callers acquires', async () => {
    const rs: any[] = await Promise.all(Array.from({ length: 8 }, () => acquireLock('r'))); expect(rs.filter((r) => r.acquired)).toHaveLength(1);
  });
  it('KNOWN LIMIT (documented): release is read-then-delete, so a delete delayed past the TTL by the platform could remove a successor\'s lock; only the invocation limit (25 s) against the TTL (120 s) excludes it', async () => {
    const a: any = await acquireLock('a'); const realGet = state.fake.kvs.get; let b: any;
    // the old holder has read its own lock, then stalls past the TTL while a successor acquires
    state.fake.kvs.get = async (...x: any[]) => { const v = await realGet(...x); if (!b) { backing.delete(SCAN_LOCK_KEY); state.fake.forget(SCAN_LOCK_KEY); b = await acquireLock('b'); } return v; };
    await releaseLock(a.owner); state.fake.kvs.get = realGet;
    expect(backing.has(SCAN_LOCK_KEY)).toBe(false);                  // the successor's lock WAS removed: this is why the margin matters
    expect(b.acquired).toBe(true);
  });
});

describe('deletion safety does not depend on the lock', () => {
  it('with NO lock at all: two concurrent confirmations of one token still start at most one deletion, and an unauthorised record is never deleted', async () => {
    state.noLock = true; seed(3); const p: any = await call({ action: 'PREVIEW' });
    const [x, y] = await Promise.all([confirm(p.confirmationToken), confirm(p.confirmationToken)]);
    expect([x, y].filter((r) => r.jobStarted === true).length).toBeLessThanOrEqual(1);
    const rest = live(); expect(rest).toContain('ft:unrelated');
  });
  it('with NO lock: simultaneous continuations and an intruding record never delete anything outside the authorised set', async () => {
    state.noLock = true; seed(130); const p: any = await call({ action: 'PREVIEW' }); const first = await confirm(p.confirmationToken); expect(first.status).toBe('IN_PROGRESS');
    const intruder = `${SNAPSHOT_KEY_PREFIX}${NOW + 77_000}`; put(intruder, { precious: true });
    for (let i = 0; i < 20; i++) { await Promise.all([call({ action: 'CONTINUE' }), call({ action: 'CONTINUE' })]); if (!backing.has(DELETE_JOB_KEY)) break; }
    expect(backing.get(intruder)).toEqual({ precious: true }); expect(backing.get('ft:unrelated')).toEqual({ keep: 1 });
    expect(live().sort()).toEqual(['ft:unrelated', intruder].sort());
  });
  it('a stale holder that resumes after losing the lock only repeats idempotent authorised deletes', async () => {
    seed(130); const p: any = await call({ action: 'PREVIEW' }); const first = await confirm(p.confirmationToken);
    backing.delete(SCAN_LOCK_KEY); state.fake.forget(SCAN_LOCK_KEY);   // lock lost
    state.noLock = true; let r: any = first; for (let i = 0; i < 20 && r.status === 'IN_PROGRESS'; i++) r = await call({ action: 'CONTINUE' });
    expect(r.status).toBe('DELETED'); expect(live()).toEqual(['ft:unrelated']);
  });
});
