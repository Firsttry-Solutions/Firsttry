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
import { handler as del, DELETE_TOKEN_KEY, DELETE_JOB_KEY, BATCH_KEYS, MANIFEST_MAX_KEYS } from '../../src/resolvers/ft_deleteSnapshots_v1';
import { CHAIN_ENTRY_PREFIX, CHAIN_HEAD_KEY } from '../../src/governance/hashChain';

const NOW = Date.UTC(2026, 12 - 1, 4, 3, 40, 0);
const snapKey = (i: number) => `${SNAPSHOT_KEY_PREFIX}${NOW - i * 1000}`;
const chainKey = (i: number) => `${CHAIN_ENTRY_PREFIX}${String(i).padStart(10, '0')}`;
const A = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-1' };
const call = (p: any, ctx: any = A) => del({ payload: p, context: ctx });
const put = (k: string, v: unknown = { v: 1 }) => { backing.set(k, v); state.fake.track(k); };
const seed = (n: number) => {
  for (let i = 0; i < n; i++) { put(snapKey(i)); put(chainKey(i), { chainIndex: i, snapshotKey: snapKey(i) }); }
  put('ft:snapshot:last:v1', { snapshotId: snapKey(0) }); put('ft:snapshot:index:v1', { entries: [] }); put(CHAIN_HEAD_KEY, { lastIndex: n - 1, lastHash: 'h' });
  put('ft:unrelated:setting', { keep: true });
};
const authorised = (n: number) => new Set<string>([...Array.from({ length: n }, (_, i) => snapKey(i)), ...Array.from({ length: n }, (_, i) => chainKey(i)), 'ft:snapshot:last:v1', 'ft:snapshot:index:v1', CHAIN_HEAD_KEY]);
const noise = (k: string) => k === DELETE_TOKEN_KEY || k.startsWith('ft:scan:lock') || k.startsWith('__entity__:ftlock');
const keysNow = () => new Set([...backing.keys()].filter((k) => !noise(k) && k !== DELETE_JOB_KEY));
const preview = async () => (await call({ action: 'PREVIEW' })) as any;
const confirm = (t: string) => call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' }) as Promise<any>;
const drain = async (first: any) => { let r = first; for (let i = 0; i < 100 && r.status === 'IN_PROGRESS'; i++) r = await call({ action: 'CONTINUE' }); return r; };

beforeEach(() => {
  backing.clear(); state.legacy.clear(); state.fake.reset();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW));
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('exact authorised deletion set (multi-batch, > 100 records)', () => {
  it('deletes exactly the authorised records across several invocations and nothing else; the counts are exact', async () => {
    const N = 130; seed(N); expect(N * 2).toBeGreaterThan(BATCH_KEYS);
    const before = keysNow(); const p = await preview();
    const first = await confirm(p.confirmationToken);
    expect(first.status).toBe('IN_PROGRESS'); expect(first.jobStarted).toBe(true);
    const last = await drain(first);
    expect(last.status).toBe('DELETED'); expect(last.deleted).toBe(N * 2);
    const gone = new Set([...before].filter((k) => !keysNow().has(k)));
    expect(gone).toEqual(authorised(N));
    expect([...keysNow()]).toEqual(['ft:unrelated:setting']);
    expect(backing.has(DELETE_JOB_KEY)).toBe(false);
  });
});

describe('scope cannot expand after authorisation', () => {
  it('a record that appears while the job is open (any writer, even one that bypassed the lock) is never deleted and is reported, not hidden', async () => {
    seed(130); const p = await preview(); const first = await confirm(p.confirmationToken); expect(first.status).toBe('IN_PROGRESS');
    const intruder = `${SNAPSHOT_KEY_PREFIX}${NOW + 99_000}`; const intruderChain = chainKey(500);
    put(intruder, { precious: 'new evidence' }); put(intruderChain, { precious: 'new chain' });
    const last = await drain(first);
    expect(last.status).toBe('PARTIAL'); expect(last.reasonCode).toBe('RECORDS_OUTSIDE_AUTHORISATION');   // never a claim that everything was deleted
    expect(backing.get(intruder)).toEqual({ precious: 'new evidence' }); expect(backing.get(intruderChain)).toEqual({ precious: 'new chain' });
    // the chain head is kept because chain records survive: a survivor is never left without its head
    expect(keysNow()).toEqual(new Set(['ft:unrelated:setting', intruder, intruderChain, CHAIN_HEAD_KEY]));
    expect(backing.has(DELETE_JOB_KEY)).toBe(false);                   // the job is closed: the customer is not locked out
  });
  it('a record that appears between the preview and the confirmation invalidates the confirmation and nothing is deleted', async () => {
    seed(5); const p = await preview(); put(snapKey(77)); const before = JSON.stringify([...backing.entries()].filter(([k]) => !noise(k)));
    const r = await confirm(p.confirmationToken);
    expect(r.ok).toBe(false); expect(r.reasonCode).toBe('CONFIRMATION_STALE');
    expect(JSON.stringify([...backing.entries()].filter(([k]) => !noise(k)))).toBe(before); expect(backing.has(DELETE_JOB_KEY)).toBe(false);
  });
});

describe('strict point reads with an eventually consistent query', () => {
  it('a query that later omits every remaining record cannot produce a false completion: records are deleted by strict reads and DELETED is only reported once they read back absent', async () => {
    const N = 130; seed(N); const p = await preview(); const first = await confirm(p.confirmationToken); expect(first.status).toBe('IN_PROGRESS');
    state.fake.hideFromQuery((k: string) => k.startsWith(SNAPSHOT_KEY_PREFIX) || k.startsWith(CHAIN_ENTRY_PREFIX));
    const last = await drain(first);
    expect(last.status).toBe('DELETED');
    expect([...keysNow()]).toEqual(['ft:unrelated:setting']);
  });
  it('a query that omits a record at confirmation time (present at preview) cannot shrink the scope: strictly read membership still names it, so it is deleted and nothing survives', async () => {
    seed(5); const p = await preview(); state.fake.hideFromQuery((k: string) => k === snapKey(2));
    const r = await confirm(p.confirmationToken);
    expect(r.status).toBe('DELETED'); expect(keysNow().has(snapKey(2))).toBe(false); expect([...keysNow()]).toEqual(['ft:unrelated:setting']);
  });
  it('a query that reports a record that does not exist (stale listing) deletes nothing that was not stored and still completes truthfully', async () => {
    seed(3); state.fake.addQueryGhost(`${SNAPSHOT_KEY_PREFIX}${NOW - 555_000}`);
    const p = await preview(); const r = await drain(await confirm(p.confirmationToken));
    expect(r.status).toBe('DELETED'); expect([...keysNow()]).toEqual(['ft:unrelated:setting']);
  });
  it('a dataset larger than the authorisable maximum gets no token', async () => {
    for (let i = 0; i < MANIFEST_MAX_KEYS + 1; i++) put(snapKey(i));
    const r = await preview(); expect(r.ok).toBe(false); expect(r.reasonCode).toBe('DATASET_TOO_LARGE_TO_VERIFY'); expect(r.confirmationToken).toBeUndefined();
  });
});

describe('interruption', () => {
  it('a crash after deleting and before anything is recorded leaves exact counts and no scope change on the next continuation', async () => {
    const N = 130; seed(N); const p = await preview();
    const real = state.fake.kvs.batchDelete; let armed = true;
    state.fake.kvs.batchDelete = async (items: any[]) => { const r = await real(items); if (armed) { armed = false; throw new Error('worker killed after delete'); } return r; };
    const killed: any = await confirm(p.confirmationToken);            // a rejected batch is a structured failure: PARTIAL with its code, never DELETED
    expect(killed.status).toBe('PARTIAL'); expect(killed.failureCodes).toContain('BATCH_DELETE:Error');
    state.fake.kvs.batchDelete = real;
    expect(backing.has(DELETE_JOB_KEY)).toBe(true);                    // the job survives, so collection stays refused
    const last = await drain(await call({ action: 'CONTINUE' }));
    expect(last.status).toBe('DELETED'); expect(last.deleted).toBe(N * 2);
    expect([...keysNow()]).toEqual(['ft:unrelated:setting']);
  });
});

describe('concurrency (the store serialises writes; the interleaving of the callers is arbitrary)', () => {
  it('two simultaneous confirmations of one token: exactly one starts the deletion; storage ends with exactly the authorised set removed', async () => {
    seed(6); const p = await preview();
    const [x, y] = await Promise.all([confirm(p.confirmationToken), confirm(p.confirmationToken)]);
    expect([x, y].filter((r) => r.jobStarted === true)).toHaveLength(1);
    expect([x, y].filter((r) => r.ok === false)).toHaveLength(1);
    expect([...keysNow()]).toEqual(['ft:unrelated:setting']);
  });
  it('two simultaneous confirmations with different tokens: only the token of the latest preview can start a deletion', async () => {
    seed(6); const a = await preview(); const b = await preview();
    const [x, y] = await Promise.all([confirm(a.confirmationToken), confirm(b.confirmationToken)]);
    expect(x.ok).toBe(false); expect(x.jobStarted).not.toBe(true);       // the replaced token can never start a deletion
    // The latest token either started the deletion or was refused only because the other call held the lock at that instant; the refused
    // attempt of the older token did not consume it, so a retry succeeds. Both orders are legitimate; neither deletes anything unauthorised.
    const final = y.jobStarted === true ? y : (expect(y.reasonCode).toBe('OPERATION_IN_PROGRESS'), await confirm(b.confirmationToken));
    expect(final.jobStarted).toBe(true);
    expect([...keysNow()]).toEqual(['ft:unrelated:setting']);
  });
  it('two simultaneous previews yield at most one token that can ever delete, and only once', async () => {
    seed(6); const rs = await Promise.all([preview(), preview()]);
    const tokens = rs.filter((r) => r.confirmationToken).map((r) => r.confirmationToken as string);
    const outcomes: any[] = []; for (const t of tokens) outcomes.push(await confirm(t));
    expect(outcomes.filter((o) => o.jobStarted === true).length).toBeLessThanOrEqual(1);
    expect(tokens.length).toBeGreaterThanOrEqual(1);
  });
  it('two simultaneous continuations never double-count, never delete outside the authorised set, and finish exactly once', async () => {
    seed(130); const p = await preview(); await confirm(p.confirmationToken);
    let results: any[] = [];
    for (let i = 0; i < 20; i++) {
      const pair = await Promise.all([call({ action: 'CONTINUE' }), call({ action: 'CONTINUE' })]);
      results = results.concat(pair);
      if (pair.some((r: any) => r.status === 'DELETED')) break;
    }
    expect(results.filter((r) => r.status === 'DELETED')).toHaveLength(1);
    for (const r of results) if (r.status === 'DELETED' || r.status === 'IN_PROGRESS') expect(r.deleted).toBeLessThanOrEqual(260);
    expect([...keysNow()]).toEqual(['ft:unrelated:setting']);
  });
  it('a repeated continuation after completion changes nothing', async () => {
    seed(3); const p = await preview(); expect((await confirm(p.confirmationToken)).status).toBe('DELETED');
    put('ft:unrelated:later', { v: 2 }); put(snapKey(900), { fresh: true });
    const before = JSON.stringify([...backing.entries()].filter(([k]) => !noise(k)));
    const r = await call({ action: 'CONTINUE' }); expect(r.ok).toBe(false); expect(r.reasonCode).toBe('NO_DELETION_IN_PROGRESS');
    expect(JSON.stringify([...backing.entries()].filter(([k]) => !noise(k)))).toBe(before);
  });
});

describe('an invalid token does not consume the valid outstanding confirmation', () => {
  it('a well-formed wrong token is refused without touching the stored confirmation, which then still works', async () => {
    seed(4); const p = await preview(); const stored = JSON.stringify(backing.get(DELETE_TOKEN_KEY));
    const bad = await confirm('f'.repeat(32)); expect(bad.ok).toBe(false); expect(bad.reasonCode).toBe('CONFIRMATION_INVALID');
    expect(JSON.stringify(backing.get(DELETE_TOKEN_KEY))).toBe(stored);
    expect((await confirm(p.confirmationToken)).status).toBe('DELETED');
  });
});

describe('request content cannot widen the scope', () => {
  it('installation, cloud or key fields in the payload are ignored', async () => {
    seed(3); put('ft:other:installation:record', { keep: true });
    const p: any = await call({ action: 'PREVIEW', cloudId: 'other-cloud', installationId: 'other', keyPrefix: 'ft:' });
    const r: any = await call({ action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE', cloudId: 'other-cloud', keys: ['ft:other:installation:record'] });
    expect(r.status).toBe('DELETED'); expect(backing.get('ft:other:installation:record')).toEqual({ keep: true });
  });
});

describe('structured hosted-observation logging is privacy-safe and shows the platform contract in use', () => {
  it('a confirmation logs the swap shape and that expiry metadata was returned, and the logs never contain a token, an account id, a key name or evidence', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.map((x) => String(x)).join(' ')); });
    seed(3); const p = await preview(); const r = await confirm(p.confirmationToken); expect(r.status).toBe('DELETED');
    const all = lines.join('\n');
    const rec = JSON.parse(lines.find((l) => l.startsWith('[FT_DELETE_CALL]') && l.includes('"action":"CONFIRM"'))!.replace('[FT_DELETE_CALL] ', ''));
    expect(rec).toMatchObject({ action: 'CONFIRM', ok: true, status: 'DELETED', swapShape: 'wrapped', expireMetaReturned: true, authorisedKeys: 6 });
    expect(all).not.toContain(p.confirmationToken); expect(all).not.toContain('admin-1'); expect(all).not.toContain(SNAPSHOT_KEY_PREFIX); expect(all).not.toContain('ft:unrelated');
  });
});
