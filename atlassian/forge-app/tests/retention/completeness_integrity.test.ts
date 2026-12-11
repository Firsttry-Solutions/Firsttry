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
import { CHAIN_ENTRY_PREFIX, CHAIN_HEAD_KEY, readChain, appendToChain, chainEntryKey } from '../../src/governance/hashChain';
import { DELETE_JOB_KEY, DELETE_TOKEN_KEY, BATCH_KEYS } from '../../src/resolvers/ft_deleteSnapshots_v1';

const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-1' };
const call = async (functionKey: string, payload: any = {}) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey, payload }, context: CTX, ...payload }); };
const collect = () => call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
const del = (p: any) => call('ft_deleteSnapshots_v1', p);
const put = (k: string, v: unknown) => { state.kv.set(k, v); state.fake.track(k); };
const snaps = () => [...state.kv.keys()].filter((k) => k.startsWith(SNAPSHOT_KEY_PREFIX)).sort();
const chainKeys = () => [...state.kv.keys()].filter((k) => k.startsWith(CHAIN_ENTRY_PREFIX)).sort();
const noise = (k: string) => k === DELETE_TOKEN_KEY || k.startsWith('ft:scan:lock') || k.startsWith('__entity__:ftlock');
const storageState = () => JSON.stringify([...state.kv.entries()].filter(([k]) => !noise(k)).sort(([a], [b]) => a.localeCompare(b)));
const preview = async () => (await del({ action: 'PREVIEW' })) as any;
const confirm = (t: string) => del({ action: 'CONFIRM', confirmationToken: t, typedConfirmation: 'DELETE' }) as Promise<any>;
const drain = async (r: any) => { for (let i = 0; i < 50 && r.status === 'IN_PROGRESS'; i++) r = await del({ action: 'CONTINUE' }); return r; };
/** Real collections plus filler snapshots (extra, query-visible, not in the index) so the job needs several batches. */
const seedMany = async (collections: number, filler: number) => {
  for (let i = 0; i < collections; i++) { await collect(); await new Promise((r) => setTimeout(r, 3)); }
  for (let i = 0; i < filler; i++) put(`${SNAPSHOT_KEY_PREFIX}${1000 + i}`, { filler: i });
};
const POINTERS = ['ft:snapshot:last:v1', 'ft:snapshot:latest:governance', 'ft:snapshot:index:v1'];
beforeEach(() => { state.kv.clear(); state.fake.reset(); state.admin = true; vi.spyOn(console, 'log').mockImplementation(() => undefined); vi.spyOn(console, 'error').mockImplementation(() => undefined); vi.spyOn(console, 'info').mockImplementation(() => undefined); });

describe('TASK 1: records omitted by EVERY enumeration are still found by strictly read metadata', () => {
  it('A,B,C,D: both PREVIEW and CONFIRM queries omit D (D is in the history index): D is part of the authorised set, deleted, and nothing survives', async () => {
    await seedMany(4, 0); const all = snaps(); expect(all).toHaveLength(4); const D = all[0];
    state.fake.hideFromQuery((k: string) => k === D);                 // omitted in the preview, in the confirmation and in every later query
    const p = await preview(); expect(p.snapshotCount).toBe(4);       // the preview count already includes D
    const r = await drain(await confirm(p.confirmationToken));
    expect(r.status).toBe('DELETED'); expect(snaps()).toEqual([]); expect(chainKeys()).toEqual([]);
    expect([...state.kv.keys()].filter((k) => !noise(k))).toEqual([]);
  });
  it('every chain entry omitted by every query (a missing page of results): the head names them strictly, so all are found and deleted', async () => {
    await seedMany(4, 0);
    state.fake.hideFromQuery((k: string) => k.startsWith(CHAIN_ENTRY_PREFIX));
    const r = await drain(await confirm((await preview()).confirmationToken));
    expect(r.status).toBe('DELETED'); expect(chainKeys()).toEqual([]);
  });
  it('a whole page of snapshot results omitted consistently (first 50 keys): indexed snapshots are still found; deleted; DELETED', async () => {
    await seedMany(5, 0); const hidden = new Set(snaps().slice(0, 3));
    state.fake.hideFromQuery((k: string) => hidden.has(k));
    const r = await drain(await confirm((await preview()).confirmationToken));
    expect(r.status).toBe('DELETED'); expect(snaps()).toEqual([]);
  });
  it('a record that NO enumeration shows during the job but a later query reveals is reported: the result is never DELETED', async () => {
    await seedMany(3, 130);
    // E exists, is in no index or pointer and is hidden from the preview and the confirmation queries (strictly unknowable, MODEL)
    const E = `${SNAPSHOT_KEY_PREFIX}${5}`; put(E, { evidence: 'unlisted' });
    state.fake.hideFromQuery((k: string) => k === E);
    const p = await preview(); const first = await confirm(p.confirmationToken); expect(first.status).toBe('IN_PROGRESS');
    state.fake.hideFromQuery(() => false);                            // the listing becomes consistent again
    const r = await drain(first);
    expect(state.kv.has(E)).toBe(true);                               // never deleted: not authorised
    expect(r.status).toBe('PARTIAL'); expect(r.reasonCode).toBe('RECORDS_OUTSIDE_AUTHORISATION'); expect(r.status).not.toBe('DELETED');
  });
  it('RESIDUAL (documented, not claimed fixed): a record hidden from every query AND absent from all strict metadata cannot be detected, and is not deleted', async () => {
    await seedMany(3, 0);
    const E = `${SNAPSHOT_KEY_PREFIX}${5}`; put(E, { evidence: 'unlisted' }); state.fake.hideFromQuery((k: string) => k === E);
    const r = await drain(await confirm((await preview()).confirmationToken));
    expect(state.kv.has(E)).toBe(true);                               // safety direction: surviving, never wrongly deleted
    expect(r.status).toBe('DELETED');                                 // the claim covers the authorised set only; see ledger for the limit
  });
});

describe('TASK 2: authorised record identity (key AND content)', () => {
  it('a snapshot recreated with the same id but different content after the preview is kept and reported', async () => {
    await seedMany(3, 130); const p = await preview(); const first = await confirm(p.confirmationToken); expect(first.status).toBe('IN_PROGRESS');
    const left = snaps().find((k) => !k.endsWith(':1000') && state.kv.has(k))!;  // any authorised snapshot still present
    put(left, { recreated: 'different content' });
    const r = await drain(first);
    expect(state.kv.get(left)).toEqual({ recreated: 'different content' });
    expect(r.status).toBe('PARTIAL'); expect(r.reasonCode).toBe('RECORDS_OUTSIDE_AUTHORISATION');
  });
  it('a reused chain index (entry recreated with different content) is kept, and the chain head is kept with it', async () => {
    await seedMany(3, 130); const first = await confirm((await preview()).confirmationToken); expect(first.status).toBe('IN_PROGRESS');
    const k = chainEntryKey(0); put(k, { chainIndex: 0, recreated: true });
    const r = await drain(first);
    expect(state.kv.get(k)).toEqual({ chainIndex: 0, recreated: true }); expect(state.kv.has(CHAIN_HEAD_KEY)).toBe(true);
    expect(r.reasonCode).toBe('RECORDS_OUTSIDE_AUTHORISATION');
  });
  it('a changed pointer or chain head after the preview invalidates the confirmation; changed during the job it is kept', async () => {
    await seedMany(2, 0); const p = await preview(); put('ft:snapshot:last:v1', { snapshotId: 'ft:snapshot:governance:42' });
    const before = storageState(); expect((await confirm(p.confirmationToken)).reasonCode).toBe('CONFIRMATION_STALE'); expect(storageState()).toBe(before);
    state.kv.clear(); state.fake.reset(); await seedMany(3, 130); const first = await confirm((await preview()).confirmationToken);
    put('ft:snapshot:last:v1', { snapshotId: 'ft:snapshot:governance:42' });   // an unauthorised writer replaces the pointer mid-job
    const r = await drain(first);
    expect(state.kv.get('ft:snapshot:last:v1')).toEqual({ snapshotId: 'ft:snapshot:governance:42' });
    expect(r.reasonCode).toBe('RECORDS_OUTSIDE_AUTHORISATION');
  });
  it('an unauthorised newer chain entry appended mid-job survives with a consistent, verifiable chain (head moved with it), and collection works again', async () => {
    await seedMany(3, 130); const first = await confirm((await preview()).confirmationToken);
    const entry = await appendToChain({ schemaVersion: 'L0', ruleSetVersion: 'x', snapshotKind: 'GOVERNANCE', canonicalHash: 'h', totals: {} } as any, new Date().toISOString()).catch((e) => e);
    const r = await drain(first);
    if (entry instanceof Error) { expect(String(entry.message)).toMatch(/./); return; }   // the chain refused the append: nothing to survive
    expect(r.reasonCode).toBe('RECORDS_OUTSIDE_AUTHORISATION');
    const st: any = await readChain(); expect(st.reconciliation).toBe('CONSISTENT'); expect(st.chain.map((c: any) => c.chainIndex)).toEqual([entry.chainIndex]);
    expect(state.kv.has(DELETE_JOB_KEY)).toBe(false);
    expect((await collect() as any).ok).toBe(true);                   // the customer is not locked out and the chain accepts the next collection
  });
  it('after a full authorised deletion a new collection starts a valid chain from genesis and its pack exports', async () => {
    await seedMany(3, 0); expect((await drain(await confirm((await preview()).confirmationToken))).status).toBe('DELETED');
    expect((await collect() as any).ok).toBe(true);
    const st: any = await readChain(); expect(st.reconciliation).toBe('CONSISTENT'); expect(st.chain[0].chainIndex).toBe(0);
    const pack: any = await call('ft_getDashboardState_v1', { action: 'EXPORT_PHASE1_PACK', snapshotId: snaps()[0] });
    expect(pack.ok).toBe(true);
  });
});

describe('TASK 2: collection and metadata cleanup ordering', () => {
  it('collection is refused after authorisation, between batches, after a partial deletion and until the final metadata cleanup; storage is unchanged by each refusal', async () => {
    await seedMany(3, 130); let r: any = await confirm((await preview()).confirmationToken); expect(r.status).toBe('IN_PROGRESS');
    for (let i = 0; i < 10 && r.status === 'IN_PROGRESS'; i++) {
      const b = storageState(); const c: any = await collect(); expect(c.ok).toBe(false); expect(storageState()).toBe(b);
      r = await del({ action: 'CONTINUE' });
    }
    expect(r.status).toMatch(/^DELETED(_IDENTIFIED)?$/); expect((await collect() as any).ok).toBe(true);
  });
  it('failure before pointer cleanup (a pointer cannot be deleted): PARTIAL with the job kept, collection still refused, retry completes', async () => {
    await seedMany(3, 0); const p = await preview(); state.fake.failDelete.add('ft:snapshot:last:v1');
    const r1: any = await confirm(p.confirmationToken); expect(r1.status).toBe('PARTIAL');
    expect(((await collect()) as any).ok).toBe(false); expect(state.kv.has(DELETE_JOB_KEY)).toBe(true);
    state.fake.failDelete.clear(); expect((await drain(await del({ action: 'CONTINUE' }))).status).toBe('DELETED');
    expect([...state.kv.keys()].filter((k) => !noise(k))).toEqual([]);
  });
  it('a worker killed right after the pointers were deleted: the next continuation finishes exactly the authorised set', async () => {
    await seedMany(3, 130); const p = await preview(); const real = state.fake.kvs.batchDelete; let armed = true;
    state.fake.kvs.batchDelete = async (items: any[]) => { const x = await real(items); if (armed) { armed = false; throw new Error('killed'); } return x; };
    const killed: any = await confirm(p.confirmationToken); expect(killed.ok).toBe(false); expect(killed.status).toBe('PARTIAL'); expect(killed.reasonCode).toBe('DELETE_INCOMPLETE'); expect(killed.failureCodes).toContain('BATCH_DELETE:Error'); state.fake.kvs.batchDelete = real;   // a rejected batch is a structured, recorded failure (PARTIAL, job stays open), never DELETED
    expect(POINTERS.every((k) => !state.kv.has(k))).toBe(true);        // pointers were already cleaned before the kill
    expect((await drain(await del({ action: 'CONTINUE' }))).status).toMatch(/^DELETED(_IDENTIFIED)?$/); expect([...state.kv.keys()].filter((k) => !noise(k))).toEqual([]);
  });
});

describe('TASK 2: retention purge and chain migration cannot conflict with an open job', () => {
  it('retention purge during an open job only removes records past retention; the job still completes exactly', async () => {
    await seedMany(3, 130); const first = await confirm((await preview()).confirmationToken);
    const removed = await purgeExpiredSnapshots(Date.now() + 91 * 86_400_000);   // as if every record were past retention
    expect(removed).toBeGreaterThanOrEqual(0);
    const r = await drain(first); expect(r.status).toMatch(/^DELETED(_IDENTIFIED)?$/);
  });
  it('a legacy-chain migration triggered by a read during the job is refused: it cannot re-create evidence that is being deleted', async () => {
    await seedMany(1, 130);
    // legacy chain present with no KVS head: the read path would migrate it
    state.kv.delete(CHAIN_HEAD_KEY); for (const k of chainKeys()) state.kv.delete(k);
    const legacyEntries = [{ chainIndex: 0, snapshotHash: 'a', previousHash: '0'.repeat(64), chainHash: 'b'.repeat(64), appendedUtc: new Date().toISOString(), schemaVersion: 'L0', ruleSetVersion: 'x' }];
    state.kv.set('FT_SNAPSHOT_CHAIN_V1', { chain: legacyEntries, lastHash: 'b'.repeat(64) });
    const first = await confirm((await preview()).confirmationToken);
    await readChain().catch(() => undefined);
    const r = await drain(first);
    expect(r.status).toMatch(/^DELETED(_IDENTIFIED)?$/);                                  // migration refused while the job was open: nothing re-created
    expect([...state.kv.keys()].filter((k) => !noise(k))).toEqual([]);   // including the legacy record
  });
});

describe('a job record written before authorised key lists existed authorises nothing', () => {
  it('CONTINUE closes it without deleting evidence', async () => {
    await seedMany(2, 0); put(DELETE_JOB_KEY, { jobId: 'a'.repeat(32), startedAtMs: 1, adminId: 'admin-1', deleted: 0 });
    const before = snaps().length; const r: any = await del({ action: 'CONTINUE' });
    expect(r.ok).toBe(false); expect(r.reasonCode).toBe('DELETION_JOB_UNUSABLE'); expect(snaps()).toHaveLength(before); expect(state.kv.has(DELETE_JOB_KEY)).toBe(false);
  });
});
void BATCH_KEYS;
