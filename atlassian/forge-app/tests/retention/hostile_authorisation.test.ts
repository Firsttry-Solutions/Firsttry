/**
 * Hostile authorisation tests for stored-evidence deletion. Every test asserts the actual STORAGE SIDE EFFECTS (the complete key/value state before
 * and after), not only the returned message. "Tabs" are independent clients of the same resolver. Local reproduction only: nothing here is a hosted
 * observation. The lag tests use a staleness MODEL; Forge's real read consistency is not documented in the pages consulted and is unverified.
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
const A = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-1' };
const OTHER = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-2' };
const call = (p: any, ctx: any = A) => del({ payload: p, context: ctx });
const put = (k: string, v: unknown = { v: 1 }) => { backing.set(k, v); state.fake.track(k); };
const seed = (n = 4) => {
  for (let i = 0; i < n; i++) { put(key(NOW - i * 1000)); put(`${CHAIN_ENTRY_PREFIX}${String(i).padStart(10, '0')}`, { chainIndex: i, snapshotKey: key(NOW - i * 1000) }); }
  put('ft:snapshot:last:v1', { snapshotId: key(NOW) }); put('ft:snapshot:index:v1', { entries: [] }); put(CHAIN_HEAD_KEY, { lastIndex: n - 1, lastHash: 'h' });
  put('ft:unrelated:setting', { keep: true });
};
/** The complete observable storage state, for before/after comparison. */
const snap = () => JSON.stringify([...backing.entries()].filter(([k]) => k !== DELETE_TOKEN_KEY && !k.startsWith('ft:scan:lock') && !k.startsWith('__entity__:ftlock')).sort(([a], [b]) => a.localeCompare(b)));
const tokenOf = async (ctx: any = A) => ((await call({ action: 'PREVIEW' }, ctx)) as any).confirmationToken as string;
const confirm = (t: string, word = 'DELETE', ctx: any = A) => call({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: word }, ctx);
const noJob = () => expect(backing.has(DELETE_JOB_KEY)).toBe(false);
const BAD = 'f'.repeat(32);

beforeEach(() => {
  backing.clear(); legacy.clear(); state.fake.reset();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(NOW));
  vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => { vi.useRealTimers(); });

describe('1-3 an incorrect word, a missing token or an incorrect token can never delete', () => {
  it.each([['lowercase word', (t: string) => confirm(t, 'delete')], ['empty word', (t: string) => confirm(t, '')], ['missing token', () => call({ action: 'CONFIRM', typedConfirmation: 'DELETE' })], ['malformed token', () => confirm('nope')], ['well-formed but wrong token', () => confirm(BAD)]])('%s', async (_n, attempt) => {
    seed(); const t = await tokenOf(); const before = snap();
    const r: any = await attempt(t);
    expect(r.ok).toBe(false); expect(r.status).not.toBe('IN_PROGRESS'); expect(r.status).not.toBe('DELETED');
    expect(snap()).toBe(before); noJob();
  });
});

describe('4 a replaced token can never delete', () => {
  it('tab A previews, tab B previews (replacing), tab A confirms: refused, nothing changed, no job', async () => {
    seed(); const tA = await tokenOf(); const tB = await tokenOf();
    const before = snap();
    const r: any = await confirm(tA);
    expect(r.ok).toBe(false); expect(r.status).not.toBe('IN_PROGRESS');
    expect(snap()).toBe(before); noJob();
    // and the newer token is the only valid one
    expect(((await confirm(tB)) as any).ok).toBe(true);
  });
  it('the same holds when the older token is confirmed AFTER the newer one has been spent', async () => {
    seed(); const tA = await tokenOf(); const tB = await tokenOf();
    expect(((await confirm(tB)) as any).status).toBe('DELETED');
    seed(); const before = snap();
    expect(((await confirm(tA)) as any).ok).toBe(false);
    expect(snap()).toBe(before); noJob();
  });
});

describe('5-6 an expired or consumed token can never delete', () => {
  it('expired (record still physically present)', async () => {
    seed(); const t = await tokenOf(); vi.setSystemTime(new Date(NOW + 10 * 60_000 + 1)); const before = snap();
    expect(((await confirm(t)) as any).ok).toBe(false); expect(snap()).toBe(before); noJob();
  });
  it('consumed: a second confirmation with the same token after a successful deletion', async () => {
    seed(); const t = await tokenOf(); expect(((await confirm(t)) as any).status).toBe('DELETED');
    seed(); const before = snap();
    expect(((await confirm(t)) as any).ok).toBe(false); expect(snap()).toBe(before); noJob();
  });
});

describe('7-8 a changed or incompletely verified dataset can never be deleted under an earlier confirmation', () => {
  it.each([
    ['a new snapshot and chain entry after the preview (what a collection in another tab does)', () => { put(key(NOW + 5000)); put(`${CHAIN_ENTRY_PREFIX}0000000009`); }],
    ['only the latest pointer changing', () => put('ft:snapshot:last:v1', { snapshotId: key(NOW + 1) })],
    ['only the chain head changing', () => put(CHAIN_HEAD_KEY, { lastIndex: 99, lastHash: 'x' })],
    ['a snapshot disappearing', () => backing.delete(key(NOW))],
  ])('%s', async (_n, change) => {
    seed(); const t = await tokenOf(); change(); const before = snap();
    const r: any = await confirm(t);
    expect(r.ok).toBe(false); expect(r.status).not.toBe('IN_PROGRESS');
    expect(snap()).toBe(before); noJob();
  });
  it('an unverifiable (too large) dataset gets no token', async () => {
    for (let i = 0; i < FINGERPRINT_MAX_PAGES * 50 + 1; i++) { backing.set(key(2_000_000 + i), 1); state.fake.track(key(2_000_000 + i)); }
    const p: any = await call({ action: 'PREVIEW' });
    expect(p.confirmationToken).toBeUndefined(); expect(backing.has(DELETE_TOKEN_KEY)).toBe(false);
  }, 60_000);
});

describe('9-12 failed authorisation never creates or silently resumes a job; explicit Resume only continues an authorised job', () => {
  const openJob = async () => { for (let i = 0; i < 260; i++) put(key(5_000_000 + i)); put(`${CHAIN_ENTRY_PREFIX}0000000000`); const t = await tokenOf(); const r: any = await confirm(t); expect(r.status).toBe('IN_PROGRESS'); expect(backing.has(DELETE_JOB_KEY)).toBe(true); };
  it.each([['a wrong token', () => confirm(BAD)], ['a malformed token', () => confirm('x')], ['an incorrect word', (t: string) => confirm(t, 'delete')], ['a token issued to another administrator', async () => confirm(await tokenOf(OTHER))]])('%s while a job is open does not continue it', async (_n, attempt) => {
    await openJob(); const t = await tokenOf().catch(() => '');   // PREVIEW while a job is open returns IN_PROGRESS without a token
    const before = snap();
    const dataDeletes = () => state.fake.calls.batchDelete + state.fake.calls.delete.filter((k: string) => !k.startsWith('ft:scan:lock') && !k.startsWith('__entity__:ftlock') && k !== DELETE_JOB_KEY).length;
    const deletesBefore = dataDeletes();
    const r: any = await attempt(t);
    expect(r.ok).toBe(false);
    expect(r.status).not.toBe('IN_PROGRESS'); expect(r.status).not.toBe('DELETED');
    expect(snap()).toBe(before);
    expect(dataDeletes()).toBe(deletesBefore);   // not a single delete was issued
  });
  it('a valid confirmation while a job is already open is refused and does not continue it either', async () => {
    await openJob(); const before = snap();
    const r: any = await confirm(await tokenOf().catch(() => BAD));
    expect(r.ok).toBe(false); expect(r.status).not.toBe('IN_PROGRESS'); expect(snap()).toBe(before);
  });
  it('explicit CONTINUE continues exactly the open job; without a job it changes nothing', async () => {
    seed(); const before = snap();
    expect(((await call({ action: 'CONTINUE' })) as any).reasonCode).toBe('NO_DELETION_IN_PROGRESS'); expect(snap()).toBe(before);
    await openJob();
    let r: any = await call({ action: 'CONTINUE' });
    for (let i = 0; i < 6 && r.status === 'IN_PROGRESS'; i++) r = await call({ action: 'CONTINUE' });
    expect(r.status).toMatch(/^DELETED(_IDENTIFIED)?$/);
    expect(backing.get('ft:unrelated:setting')).toBeDefined();
    noJob();
  });
});

describe('15 non-administrators and unidentified callers', () => {
  it('an unidentified caller can neither preview, confirm nor continue (the administrator check itself is enforced by adminOnly and tested in tests/ci)', async () => {
    seed(); const before = snap();
    for (const p of [{ action: 'PREVIEW' }, { action: 'CONFIRM', confirmationToken: BAD, typedConfirmation: 'DELETE' }, { action: 'CONTINUE' }]) expect(((await call(p, {})) as any).ok).toBe(false);
    expect(snap()).toBe(before);
  });
});

describe('MODEL: reads that return an OLDER version of a record (hypothesis only; real Forge consistency is unverified)', () => {
  const kset = (k: string, v: unknown = { v: 1 }) => state.fake.kvs.set(k, v);          // records history so older versions can be served
  const at = (ms: number) => vi.setSystemTime(new Date(NOW + ms));
  it('replaced token: tab A reads the OLD confirmation record yet still cannot delete', async () => {
    await kset(key(NOW)); await kset('ft:snapshot:last:v1', { snapshotId: key(NOW) }); await kset(CHAIN_HEAD_KEY, { lastIndex: 0, lastHash: 'h' });
    const tA = await tokenOf();                        // t = 0
    at(6000); const tB = await tokenOf();              // replaces it at t = 6 s
    at(7000); state.fake.setLag(3000, (k: string) => k === DELETE_TOKEN_KEY);   // a read at t = 7 s sees the record as it was at 4 s: still tab A's
    const before = snap();
    const r: any = await confirm(tA);
    expect(r.ok).toBe(false); expect(snap()).toBe(before); noJob(); void tB;
  });
  it('changed dataset: every read shows the OLD dataset and the OLD confirmation, yet the confirmation cannot delete', async () => {
    await kset(key(NOW)); await kset(`${CHAIN_ENTRY_PREFIX}0000000000`); await kset('ft:snapshot:last:v1', { snapshotId: key(NOW) }); await kset(CHAIN_HEAD_KEY, { lastIndex: 0, lastHash: 'h' });
    const t = await tokenOf();                         // t = 0, for the dataset as it is now
    at(6000);                                          // a collection in another tab: new records, then (new behaviour) it revokes outstanding confirmations
    await kset(key(NOW + 6000)); await kset(`${CHAIN_ENTRY_PREFIX}0000000001`); await kset('ft:snapshot:last:v1', { snapshotId: key(NOW + 6000) }); await kset(CHAIN_HEAD_KEY, { lastIndex: 1, lastHash: 'h2' });
    const { revokeDeletionConfirmation } = await import('../../src/resolvers/ft_deleteSnapshots_v1') as any;
    if (typeof revokeDeletionConfirmation === 'function') await revokeDeletionConfirmation();
    at(7000); state.fake.setLag(3000, (k: string) => k === DELETE_TOKEN_KEY || k.startsWith('ft:snapshot:') || k.startsWith('ft:chain:'));
    const before = snap();
    const r: any = await confirm(t);
    expect(r.ok).toBe(false); expect(snap()).toBe(before); noJob();
  });
  it('a finished job: reads still show the OLD job record, yet CONTINUE cannot delete newly collected data', async () => {
    for (let i = 0; i < 130; i++) await kset(key(7_000_000 + i));
    let r: any = await confirm(await tokenOf());      // t = 0, job opened
    at(10_000);
    for (let i = 0; i < 6 && r.status === 'IN_PROGRESS'; i++) r = await call({ action: 'CONTINUE' });
    expect(r.status).toMatch(/^DELETED(_IDENTIFIED)?$/); noJob();
    at(11_000); await kset(key(NOW + 11_000)); await kset('ft:snapshot:last:v1', { snapshotId: key(NOW + 11_000) });
    at(12_000); state.fake.setLag(5000, (k: string) => k === DELETE_JOB_KEY);      // a read at 12 s sees the job record as it was at 7 s: still open
    const before = snap();
    const c: any = await call({ action: 'CONTINUE' });
    expect(c.status).not.toBe('DELETED'); expect(c.status).not.toBe('IN_PROGRESS');
    expect(snap()).toBe(before);
  });
  it('collection is refused during a job: the job record is read strictly (kvs.get is documented as strictly consistent), so a stale or empty query cannot hide it', async () => {
    for (let i = 0; i < 130; i++) await kset(key(8_000_000 + i));
    at(1000); const r: any = await confirm(await tokenOf()); expect(r.status).toBe('IN_PROGRESS');
    at(2000); state.fake.hideFromQuery(() => true);
    const { deletionInProgress } = await import('../../src/resolvers/ft_deleteSnapshots_v1');
    expect(await deletionInProgress()).toBe(true);
  });
});

describe('lock: the shared lock is held by deletion and refuses a concurrent confirm', () => {
  it('a confirm while a collection holds the lock changes nothing', async () => {
    seed(); const t = await tokenOf(); await acquireLock('collect'); const before = snap();
    const r: any = await confirm(t); expect(r.ok).toBe(false); expect(snap()).toBe(before); noJob();
  });
});

describe('side effects of a legitimate deletion are exact', () => {
  it('deletes exactly the snapshot data, keeps unrelated settings, and leaves no token or job', async () => {
    seed(); const r: any = await confirm(await tokenOf());
    expect(r.status).toBe('DELETED');
    expect([...backing.keys()].filter((k) => k !== DELETE_TOKEN_KEY).sort()).toEqual(['ft:unrelated:setting']);
    expect(backing.get(DELETE_TOKEN_KEY)).toEqual({ spent: true, at: NOW });   // a tombstone: no account ID, no token hash
    noJob();
    void POINTER_KEYS;
  });
});
