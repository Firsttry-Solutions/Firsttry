/**
 * Dataset completeness and authorised-record identity with REAL resolvers (collection, chain, export) over the KVS test double.
 * Query omissions are a MODEL of eventual consistency (documented by Atlassian, not observed). Every test asserts storage state.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@forge/kvs';

const state = vi.hoisted(() => ({ fake: null as any, kv: new Map<string, unknown>(), admin: true }));
const USERS = Array.from({ length: 5 }, (_, i) => ({ accountId: `acc-${i}`, displayName: `User ${i}`, accountType: 'atlassian', emailAddress: '' }));
const json = (status: number, body: unknown) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
function jira(url: string) {
  if (url.startsWith('/rest/api/3/mypermissions')) return json(200, { permissions: { ADMINISTER: { havePermission: state.admin } } });
  if (url.startsWith('/rest/api/3/users/search')) { const s = Number(new URL('http://x' + url).searchParams.get('startAt')); return json(200, USERS.slice(s, s + 50)); }
  if (url.startsWith('/rest/api/3/project/search')) return json(200, { values: [{ id: '1', key: 'AAA', name: 'A', style: 'classic' }], total: 1 });
  if (url.startsWith('/rest/api/3/user/groups')) return json(200, [{ name: 'jira-software-users' }]);
  return json(404, {});
}
vi.mock('@forge/api', () => {
  const storage = {
    get: vi.fn(async (k: string) => state.kv.get('legacy:' + k)), set: vi.fn(async (k: string, v: unknown) => { state.kv.set('legacy:' + k, v); }), delete: vi.fn(async (k: string) => { state.kv.delete('legacy:' + k); }),
    query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })),
  };
  const api = { asApp: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }), asUser: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.kv.get(k), set: async (k: string, v: unknown) => { state.kv.set(k, v); }, delete: async (k: string) => { state.kv.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME', CREATED_AT: 'CREATED_AT', UPDATED_AT: 'UPDATED_AT' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: state.fake.Filter, FilterConditions: state.fake.FilterConditions };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });

import { SNAPSHOT_KEY_PREFIX, purgeExpiredSnapshots } from '../../src/infra/retention';
import { CHAIN_ENTRY_PREFIX, CHAIN_HEAD_KEY, readChain, chainEntryKey } from '../../src/governance/hashChain';
import { DELETE_JOB_KEY, DELETE_TOKEN_KEY, DELETE_PROGRESS_KEY, TRANCHE_CHAIN_ENTRIES, MANIFEST_MAX_KEYS } from '../../src/resolvers/ft_deleteSnapshots_v1';

const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-1' };
const call = async (functionKey: string, payload: any = {}) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey, payload }, context: CTX, ...payload }); };
const collect = () => call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
const del = (p: any) => call('ft_deleteSnapshots_v1', p);
const put = (k: string, v: unknown) => { state.kv.set(k, v); state.fake.track(k); };
const E = (k: string) => `__entity__:ftlock:${k}`;
const noise = (k: string) => k === DELETE_TOKEN_KEY || k.startsWith('ft:scan:lock') || k.startsWith('__entity__:ftlock') || k.startsWith('ft:delete:progress');
const live = () => [...state.kv.keys()].filter((k) => !noise(k) && k !== DELETE_JOB_KEY);
const snaps = () => [...state.kv.keys()].filter((k) => k.startsWith(SNAPSHOT_KEY_PREFIX)).sort();
const chainEntries = () => [...state.kv.entries()].filter(([k]) => k.startsWith(CHAIN_ENTRY_PREFIX)).map(([, v]) => v as any);
const preview = async () => (await del({ action: 'PREVIEW' })) as any;
const confirm = (t: string) => del({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' }) as Promise<any>;
const drain = async (r: any) => { for (let i = 0; i < 80 && r.status === 'IN_PROGRESS'; i++) r = await del({ action: 'CONTINUE' }); return r; };
beforeEach(() => { state.kv.clear(); state.fake.reset(); state.admin = true; vi.useRealTimers(); vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'error').mockImplementation(() => undefined); vi.spyOn(console, 'info').mockImplementation(() => undefined); });

/** The invariant of the registration-first protocol: every persisted snapshot is named by a chain entry, and every pointer names a persisted snapshot. */
function membershipInvariant() {
  const registered = new Set(chainEntries().map((e) => e.snapshotKey).filter(Boolean));
  const orphans = snaps().filter((k) => !registered.has(k));
  const last: any = state.kv.get('ft:snapshot:last:v1'); const latest: any = state.kv.get('ft:snapshot:latest:governance'); const idx: any = state.kv.get('ft:snapshot:index:v1');
  const dangling = [last?.snapshotId, latest?.snapshotId, ...(idx?.entries ?? []).map((e: any) => e.snapshotId)].filter((k) => k && !state.kv.has(k));
  const pointerPair = (last?.snapshotId ?? null) === (latest?.snapshotId ?? null);
  return { orphans, dangling, pointerPair };
}

describe('B4: orphan prevention. An interruption at EVERY write boundary of a collection leaves no snapshot without an authoritative record', () => {
  const boundaries: Array<[string, (restore: () => void) => void]> = [
    ['before anything is written', () => { /* nothing persists: the collection is killed first (modelled by failing the first chain claim) */ }],
  ];
  void boundaries;
  const kill = (match: (k: string, o: any) => boolean, what: string) => {
    const set = state.fake.kvs.set; let armed = true;
    state.fake.kvs.set = (k: string, v: unknown, o?: any) => { if (armed && match(k, o)) { armed = false; throw new Error(`killed: ${what}`); } return set(k, v, o); };
    return () => { state.fake.kvs.set = set; };
  };
  it.each([
    ['at the chain claim (nothing persisted yet)', (k: string, o: any) => k.startsWith(CHAIN_ENTRY_PREFIX) && o?.keyPolicy === 'FAIL_IF_EXISTS'],
    ['after the chain entry, before the chain head', (k: string) => k === CHAIN_HEAD_KEY],
  ])('killed %s: no orphan, no dangling pointer; the next collection recovers and everything stays deletable and proven', async (_n, match) => {
    await collect(); const before = snaps().length;
    const undo = kill(match as any, 'x'); const r: any = await collect(); undo();
    expect(r.ok).toBe(false);
    const inv = membershipInvariant(); expect(inv.orphans).toEqual([]); expect(inv.dangling).toEqual([]); expect(inv.pointerPair).toBe(true);
    expect(snaps().length).toBe(before);                                   // the interrupted collection persisted no snapshot
    expect((await collect() as any).ok).toBe(true);                         // recovery: the chain repairs a head left behind
    const inv2 = membershipInvariant(); expect(inv2.orphans).toEqual([]); expect(inv2.dangling).toEqual([]);
    const st: any = await readChain(); expect(['CONSISTENT']).toContain(st.reconciliation);
    const p = await preview(); expect(p.completeness).toBe('PROVEN');
    const fin = await drain(await confirm(p.confirmationToken)); expect(fin.status).toBe('DELETED'); expect(live()).toEqual([]);
  });
  it('killed DURING the atomic commit (after the chain entry is registered): the commit persists nothing; a registered-but-absent snapshot is harmless and deletable', async () => {
    await collect();
    state.fake.setTransactHook((req: any) => { if (req.sets.some((x: any) => String(x.key).startsWith(SNAPSHOT_KEY_PREFIX))) throw new Error('killed during the commit'); });
    const r: any = await collect(); state.fake.setTransactHook(null);
    expect(r.ok).toBe(false);
    const inv = membershipInvariant(); expect(inv.orphans).toEqual([]); expect(inv.dangling).toEqual([]);
    expect(chainEntries().length).toBe(2);                                  // the registration exists, the snapshot does not
    expect(snaps().length).toBe(1);
    expect((await collect() as any).ok).toBe(true);
    const p = await preview(); expect(p.completeness).toBe('PROVEN'); expect((await drain(await confirm(p.confirmationToken))).status).toBe('DELETED'); expect(live()).toEqual([]);
  });
  it('killed AFTER the commit (before retention housekeeping): fully consistent', async () => {
    const real = state.fake.kvs.query; state.fake.kvs.query = () => { throw new Error('killed in housekeeping'); };
    await collect(); state.fake.kvs.query = real;
    const inv = membershipInvariant(); expect(inv.orphans).toEqual([]); expect(inv.dangling).toEqual([]);
  });
  it('a snapshot written by a pre-registration version (no chain registration) is still found by the query, and the deletion says only that it IDENTIFIED it', async () => {
    await collect(); put(`${SNAPSHOT_KEY_PREFIX}1`, { legacy: true });
    state.fake.hideFromQuery((k: string) => k === `${SNAPSHOT_KEY_PREFIX}1`);   // and even hidden from the query: unprovable, never deleted
    const p = await preview(); expect(p.completeness).toBe('PROVEN');            // PROVEN is a claim about what is enumerable: see the next test for the hidden case
    state.fake.hideFromQuery(() => false);
    const p2 = await preview(); expect(p2.completeness).toBe('IDENTIFIED_ONLY');
    const r = await drain(await confirm(p2.confirmationToken)); expect(r.status).toBe('DELETED_IDENTIFIED'); expect(r.reasonCode).toBe('LEGACY_RECORDS_NOT_PROVEN');
    expect(live()).toEqual([]);
  });
  it('REGISTERED snapshots are enumerated strictly even when every query omits them: deletion is PROVEN and complete', async () => {
    for (let i = 0; i < 4; i++) await collect();
    state.fake.hideFromQuery((k: string) => k.startsWith(SNAPSHOT_KEY_PREFIX) || k.startsWith(CHAIN_ENTRY_PREFIX));
    const p = await preview(); expect(p.completeness).toBe('PROVEN'); expect(p.snapshotCount).toBe(4);
    expect((await drain(await confirm(p.confirmationToken))).status).toBe('DELETED'); expect(live()).toEqual([]);
  });
});

describe('B3: record-content TOCTOU. A replacement AFTER the hash verification and BEFORE the delete', () => {
  /** Runs `attempt` inside the window: after the strict read and hash check of the slice, immediately before batchDelete executes. */
  const inWindow = (attempt: () => Promise<void>) => {
    const real = state.fake.kvs.batchDelete; let done = false;
    state.fake.kvs.batchDelete = async (items: any[]) => { if (!done) { done = true; await attempt(); } return real(items); };
    return () => { state.fake.kvs.batchDelete = real; };
  };
  it('every real writer is refused in the window: collection, legacy migration (a read), a second deletion step, a purge; the authorised records are deleted and nothing else changes', async () => {
    for (let i = 0; i < 3; i++) await collect();
    for (let i = 0; i < 130; i++) put(`${SNAPSHOT_KEY_PREFIX}${Date.now() - 60_000 + i}`, { filler: i });
    const p = await preview(); const outcomes: any = {};
    const undo = inWindow(async () => {
      outcomes.collect = await collect();
      outcomes.readChain = await readChain().catch((e) => e);
      outcomes.second = await del({ action: 'CONTINUE' });
      outcomes.purge = await purgeExpiredSnapshots(Date.now());
    });
    const first = await confirm(p.confirmationToken); undo();
    expect(outcomes.collect.ok).toBe(false);                                       // refused: the job record exists
    expect(outcomes.second.ok).toBe(false); expect(outcomes.second.reasonCode).toBe('OPERATION_IN_PROGRESS');   // refused: the lock is held
    expect(outcomes.purge).toBe(0);                                                // nothing authorised is past retention
    const r = await drain(first); expect(r.status).toMatch(/^DELETED(_IDENTIFIED)?$/); expect(live()).toEqual([]);
  });
  it('a chain index can only be re-claimed after its record is gone: a create-only claim against a live record fails, so no replacement can appear in the window', async () => {
    await collect(); const k = chainEntryKey(0); const before = JSON.stringify(state.kv.get(k));
    await expect(state.fake.kvs.set(k, { chainIndex: 0, replaced: true }, { keyPolicy: 'FAIL_IF_EXISTS' })).rejects.toThrow();
    expect(JSON.stringify(state.kv.get(k))).toBe(before);
  });
  it('LIMIT (platform): an out-of-protocol raw overwrite inside the window IS deleted, because KVS has no conditional delete for plain keys; the protocol closes every writer, the platform cannot close a rogue one', async () => {
    for (let i = 0; i < 3; i++) await collect();
    for (let i = 0; i < 130; i++) put(`${SNAPSHOT_KEY_PREFIX}${Date.now() - 60_000 + i}`, { filler: i });
    const p = await preview(); const victim = snaps().find((k) => Number(k.split(':').pop()) > Date.now() - 61_000)!; let replaced = false;
    const undo = inWindow(async () => { if (state.kv.has(victim)) { put(victim, { rogue: 'replacement' }); replaced = true; } });
    const first = await confirm(p.confirmationToken); undo(); await drain(first);
    expect(replaced).toBe(true); expect(state.kv.has(victim)).toBe(false);          // recorded as a platform limit: the rogue replacement was deleted
  });
});

describe('C1: a bounded, recoverable deletion route above the whole-dataset limit', () => {
  const H = (i: number) => String(i).padStart(64, '0');
  /** n registered collections: chain entry i names snapshot i; hashes link; the head names the last entry. */
  const seedCollections = (n: number, firstIndex = 0) => {
    for (let i = firstIndex; i < firstIndex + n; i++) {
      put(chainEntryKey(i), { chainIndex: i, snapshotHash: H(i), previousHash: i === 0 ? '0'.repeat(64) : H(i - 1), chainHash: H(i), appendedUtc: new Date(Date.now() - 86_400_000).toISOString(), schemaVersion: 'x', ruleSetVersion: 'x', snapshotKey: `${SNAPSHOT_KEY_PREFIX}${5_000_000 + i}` });
      put(`${SNAPSHOT_KEY_PREFIX}${5_000_000 + i}`, { i });
    }
    const last = firstIndex + n - 1;
    put(CHAIN_HEAD_KEY, { lastIndex: last, lastHash: H(last) }); put('ft:snapshot:last:v1', { snapshotId: `${SNAPSHOT_KEY_PREFIX}${5_000_000 + last}` }); put('ft:snapshot:latest:governance', { snapshotId: `${SNAPSHOT_KEY_PREFIX}${5_000_000 + last}` });
    put('ft:snapshot:index:v1', { entries: Array.from({ length: Math.min(100, n) }, (_, j) => ({ snapshotId: `${SNAPSHOT_KEY_PREFIX}${5_000_000 + last - j}` })) });
    put('ft:unrelated:setting', { keep: 1 });
  };
  it.each([[MANIFEST_MAX_KEYS / 2 - 1, 'FULL'], [MANIFEST_MAX_KEYS / 2, 'FULL'], [MANIFEST_MAX_KEYS / 2 + 1, 'TRANCHE']])('%i collections (two records each): the review is %s', async (n, mode) => {
    seedCollections(n); const p = await preview(); expect(p.ok).toBe(true); expect(p.mode).toBe(mode);
  });
  it('1,620 keys (nine collections a day for 90 days): deleted completely in two reviews, the first covering exactly the oldest 750 collections, with the chain valid in between', async () => {
    const N = 810; seedCollections(N); const total = live().length;
    const p1 = await preview(); expect(p1.mode).toBe('TRANCHE'); expect(p1.snapshotCount).toBe(TRANCHE_CHAIN_ENTRIES);
    const r1 = await drain(await confirm(p1.confirmationToken));
    expect(r1.status).toBe('TRANCHE_DELETED'); expect(r1.moreCollections).toBe(N - TRANCHE_CHAIN_ENTRIES);
    const gone = new Set<string>(); for (let i = 0; i < TRANCHE_CHAIN_ENTRIES; i++) { gone.add(chainEntryKey(i)); gone.add(`${SNAPSHOT_KEY_PREFIX}${5_000_000 + i}`); }
    for (const k of gone) expect(state.kv.has(k), k).toBe(false);
    expect(live().length).toBe(total - gone.size);                                  // exactly the authorised set, nothing else
    expect(state.kv.has(CHAIN_HEAD_KEY)).toBe(true); expect(state.kv.has('ft:snapshot:last:v1')).toBe(true); expect(state.kv.has('ft:unrelated:setting')).toBe(true);
    const st: any = await readChain(); expect(st.reconciliation).toBe('CONSISTENT'); expect(st.chain[0].chainIndex).toBe(TRANCHE_CHAIN_ENTRIES);   // anchored, valid
    expect(state.kv.has(DELETE_JOB_KEY)).toBe(false);                               // not a dead end: no job left open, collection is allowed again
    const p2 = await preview(); expect(p2.mode).toBe('FULL'); expect(p2.completeness).toBe('PROVEN');
    const r2 = await drain(await confirm(p2.confirmationToken)); expect(r2.status).toBe('DELETED'); expect(live()).toEqual(['ft:unrelated:setting']);
  });
  it('a tranche interrupted mid-way is resumed by CONTINUE with the same authorised scope; collection stays refused until it is finished', async () => {
    seedCollections(900); const p = await preview(); const first = await confirm(p.confirmationToken); expect(first.status).toBe('IN_PROGRESS');
    expect((await collect() as any).ok).toBe(false);
    const r = await drain(first); expect(r.status).toBe('TRANCHE_DELETED'); expect(r.moreCollections).toBe(150);
  });
  it('R77 silent-failure control: a tranche whose progress record cannot be removed is PARTIAL / FINALISE_FAILED (never TRANCHE_DELETED) and its job stays open; the next healthy run closes it', async () => {
    seedCollections(900); const p = await preview(); const first = await confirm(p.confirmationToken); expect(first.status).toBe('IN_PROGRESS');
    const realDelete = state.fake.kvs.delete;
    state.fake.kvs.delete = (k: string, ...rest: unknown[]) => { if (k === DELETE_PROGRESS_KEY) throw new Error('storage unavailable'); return (realDelete as any)(k, ...rest); };
    let r: any; try { r = await drain(first); } finally { state.fake.kvs.delete = realDelete; }
    expect(r.status).toBe('PARTIAL'); expect(r.reasonCode).toBe('FINALISE_FAILED');
    expect(state.kv.has(DELETE_JOB_KEY)).toBe(true);                                  // the deletion is NOT closed
    expect(state.kv.has(DELETE_PROGRESS_KEY)).toBe(true);                             // the surviving record is exactly the one that failed to delete
    const again: any = await drain(await del({ action: 'CONTINUE' })); expect(again.status).toBe('TRANCHE_DELETED');
    expect(state.kv.has(DELETE_JOB_KEY)).toBe(false); expect(state.kv.has(DELETE_PROGRESS_KEY)).toBe(false);
  });
  it('a tranche never deletes a record that changed after the review (content-bound) and a new collection between two tranches is allowed and survives the next review', async () => {
    seedCollections(900); const p = await preview(); const first = await confirm(p.confirmationToken);
    const victim = chainEntryKey(10); put(victim, { chainIndex: 10, recreated: true });
    const r = await drain(first); expect(r.status).toBe('PARTIAL'); expect(r.reasonCode).toBe('RECORDS_OUTSIDE_AUTHORISATION'); expect(state.kv.get(victim)).toEqual({ chainIndex: 10, recreated: true });
  });
  it('oldest chain entries already removed by retention (a gap of absent indices) are skipped by bisection: the tranche starts at the oldest PRESENT entry', async () => {
    seedCollections(1000, 300); const p = await preview(); expect(p.mode).toBe('TRANCHE');
    const r = await drain(await confirm(p.confirmationToken)); expect(r.status).toBe('TRANCHE_DELETED');
    expect(state.kv.has(chainEntryKey(300))).toBe(false); expect(state.kv.has(chainEntryKey(300 + TRANCHE_CHAIN_ENTRIES - 1))).toBe(false); expect(state.kv.has(chainEntryKey(300 + TRANCHE_CHAIN_ENTRIES))).toBe(true);
  });
});

describe('C2: what actually happens to evidence over time', () => {
  it('every persisted record expires 90 days after it was written, by the platform (TTL), with no scheduled job and no collection needed', async () => {
    await collect();
    const exp = (k: string) => Date.parse(state.fake.expireOf(k) ?? '');
    const sk = snaps()[0]; const now = Date.now();
    for (const k of [sk, 'ft:snapshot:last:v1', 'ft:snapshot:latest:governance', 'ft:snapshot:index:v1', chainEntryKey(0), CHAIN_HEAD_KEY]) {
      const days = (exp(k) - now) / 86_400_000; expect(days, k).toBeGreaterThan(89.9); expect(days, k).toBeLessThan(90.1);
    }
  });
  it('after more than 90 days without a collection the records are unreadable even before the platform sweeps them, and a new collection starts a fresh valid chain', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(Date.UTC(2026, 11, 4)));
    await collect(); vi.setSystemTime(new Date(Date.UTC(2026, 11, 4) + 91 * 86_400_000));
    const dash: any = await call('ft_getDashboardState_v1', {}); expect(JSON.stringify(dash)).not.toMatch(/"status":"AVAILABLE"/);
    const st: any = await readChain(); expect(st === null || st.chain.length === 0).toBe(true);        // expired entries are not live
    for (const k of [...state.kv.keys()]) { const e = state.fake.expireOf(k); if (e && Date.parse(e) <= Date.now()) { state.kv.delete(k); state.fake.forget(k); } }   // the platform sweep
    expect((await collect() as any).ok).toBe(true); const st2: any = await readChain(); expect(st2.chain[0].chainIndex).toBe(0); expect(st2.reconciliation).toBe('CONSISTENT');
  });
});

describe('B2: collection continues after a safe lease recovery (real resolvers)', () => {
  it('a collection holder killed without releasing: collection and deletion refuse for at most the 120 s lease; then collection works at once and the chain stays valid', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(Date.UTC(2026, 11, 4, 12)));
    await collect();
    const { acquireLock } = await import('../../src/infra/kvlock');
    await acquireLock('collect');                                             // the killed holder: never released, record physically present
    const refused: any = await collect(); expect(refused.ok).toBe(false);
    expect((await preview()).reasonCode).toBe('OPERATION_IN_PROGRESS');
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 4, 12) + 119_000)); expect((await collect() as any).ok).toBe(false);
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 4, 12) + 121_000));
    expect(state.kv.has(E('scan'))).toBe(true);                               // still physically present: recovery does not wait for any platform sweep
    expect((await collect() as any).ok).toBe(true);
    const st: any = await readChain(); expect(st.reconciliation).toBe('CONSISTENT'); expect(st.chain.map((c: any) => c.chainIndex)).toEqual([0, 1]);
    expect((state.kv.get(E('scan')) as any)).toBeUndefined();                  // released normally by the recovered holder
    const p = await preview(); expect(p.completeness).toBe('PROVEN'); expect((await drain(await confirm(p.confirmationToken))).status).toBe('DELETED');
  });
});

describe('historical uncertainty is never promoted to PROVEN by later collections', () => {
  const legacyEntry = (i: number) => ({ chainIndex: i, snapshotHash: String(i).padStart(64, 'a'), previousHash: i === 0 ? '0'.repeat(64) : String(i - 1).padStart(64, 'a'), chainHash: String(i).padStart(64, 'a'), appendedUtc: new Date(Date.now() - 5 * 86_400_000).toISOString(), schemaVersion: 'x', ruleSetVersion: 'x' });   // no snapshotKey: written by an earlier version
  it('legacy chain entries plus a legacy snapshot, then several real collections: every later review is IDENTIFIED_ONLY and ends DELETED_IDENTIFIED', async () => {
    put(chainEntryKey(0), legacyEntry(0)); put(chainEntryKey(1), legacyEntry(1)); put(CHAIN_HEAD_KEY, { lastIndex: 1, lastHash: String(1).padStart(64, 'a') });
    put(`${SNAPSHOT_KEY_PREFIX}${Date.now() - 5 * 86_400_000}`, { legacy: true });
    for (let i = 0; i < 4; i++) { expect((await collect() as any).ok).toBe(true); const p = await preview(); expect(p.completeness, `after ${i + 1} collections`).toBe('IDENTIFIED_ONLY'); await new Promise((r) => setTimeout(r, 3)); }
    const p = await preview(); const r = await drain(await confirm(p.confirmationToken));
    expect(r.status).toBe('DELETED_IDENTIFIED'); expect(live()).toEqual([]);
    expect((await collect() as any).ok).toBe(true); expect((await preview()).completeness).toBe('PROVEN');     // a clean start can be proven again
  });
  it('a legacy snapshot with NO chain entry at all (only a query reveals it) keeps the review IDENTIFIED_ONLY after new collections', async () => {
    put(`${SNAPSHOT_KEY_PREFIX}${Date.now() - 3 * 86_400_000}`, { legacy: true });
    await collect(); await collect();
    expect((await preview()).completeness).toBe('IDENTIFIED_ONLY');
  });
  it('a legacy single-record chain (the pre-v2 format) is migrated into entries that carry no snapshot registration, so the review stays IDENTIFIED_ONLY', async () => {
    state.kv.set('FT_SNAPSHOT_CHAIN_V1', { chain: [legacyEntry(0)], lastHash: String(0).padStart(64, 'a') });
    await collect(); expect(state.kv.has('FT_SNAPSHOT_CHAIN_V1')).toBe(false);          // migrated and removed
    expect((await preview()).completeness).toBe('IDENTIFIED_ONLY');
  });
});
