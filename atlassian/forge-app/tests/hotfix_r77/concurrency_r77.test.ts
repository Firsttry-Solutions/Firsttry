import '@forge/kvs';

const state = vi.hoisted(() => ({ fake: null as any, kv: new Map<string, unknown>(), legacyKeys: new Set<string>(), admin: true, gate: null as null | Promise<void>, jiraDown: false }));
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
    get: vi.fn(async (k: string) => state.kv.get(k)),
    set: vi.fn(async (k: string, v: unknown) => { state.legacyKeys.add(k); state.kv.set(k, v); }),
    delete: vi.fn(async (k: string) => { state.kv.delete(k); }),
    query: vi.fn(() => ({ where: () => ({ limit: () => ({ getMany: async () => ({ results: [] }) }) }) })),
  };
  const api = { asApp: () => ({ requestJira: async (u: any) => { if (state.gate) await state.gate; if (state.jiraDown) throw new TypeError('jira down'); return jira(String(u?.value ?? u)); } }), asUser: () => ({ requestJira: async (u: any) => { if (state.gate) await state.gate; if (state.jiraDown) throw new TypeError('jira down'); return jira(String(u?.value ?? u)); } }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.kv.get(k), set: async (k: string, v: unknown) => { state.kv.set(k, v); }, delete: async (k: string) => { state.kv.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: state.fake.Filter, FilterConditions: state.fake.FilterConditions };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });

import { acquireLock, releaseLock, SCAN_LOCK_ENTITY, SCAN_LOCK_ID, LOCK_LEASE_MS } from '../../src/infra/kvlock';

const CTX = { cloudId: 'cloud-store-1', installContext: 'ari:cloud:jira::site/cloud-store-1', accountId: 'admin-1' };
const call = async (functionKey: string, payload: any = {}) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey, payload }, context: CTX, ...payload }); };
const del = (payload: any) => call('ft_deleteSnapshots_v1', payload);
const preview = () => del({ action: 'PREVIEW' });
const confirm = (token: string) => del({ action: 'CONFIRM', confirmationToken: token, typedConfirmation: 'DELETE' });
const drain = async (r: any) => { for (let i = 0; i < 60 && r.status === 'IN_PROGRESS'; i++) r = await del({ action: 'CONTINUE' }); return r; };
const collected = () => [...state.kv.keys()].filter((k) => k.startsWith('ft:collect:v1:'));
const lockRecord = async () => { const { kvs } = await import('@forge/kvs'); return (kvs as any).entity(SCAN_LOCK_ENTITY).get(SCAN_LOCK_ID); };
const opened = () => {      // suspends the next refreshNow inside its first collection write (after it took the lease)
  let open!: () => void; const gate = new Promise<void>((r) => { open = r; }); const real = state.fake.kvs.set;
  state.fake.kvs.set = async (k: string, v: unknown, o?: any) => { if (String(k).startsWith('ft:collect:v1:')) await gate; return real(k, v, o); };
  return () => { state.fake.kvs.set = real; open(); };
};
beforeEach(() => { state.kv.clear(); state.legacyKeys.clear(); state.fake.reset(); state.admin = true; state.gate = null; state.jiraDown = false; vi.restoreAllMocks(); });

describe('collection (refreshNow) and delete-all are mutually exclusive through the shared ftlock lease', () => {
  it('refreshNow is refused while a deletion step holds the lease, and writes nothing', async () => {
    const l = await acquireLock('delete'); expect(l.acquired).toBe(true);
    const r: any = await call('refreshNow', {});
    expect(r).toMatchObject({ ok: false, errorCode: 'OPERATION_IN_PROGRESS' }); expect(collected()).toEqual([]);
    await releaseLock((l as any).owner);
  });
  it('a deletion action is refused while a collection holds the lease (real interleaving: refreshNow is suspended inside its first collection write)', async () => {
    const open = opened();
    const running = call('refreshNow', {});                               // holds the lease, blocked at the gate
    await vi.waitFor(async () => { expect((await lockRecord())?.purpose).toBe('collect'); });
    for (const payload of [{ action: 'PREVIEW' }, { action: 'CONTINUE' }, { action: 'CONFIRM', confirmationToken: 'a'.repeat(32), typedConfirmation: 'DELETE' }]) {
      expect(await del(payload), JSON.stringify(payload)).toMatchObject({ ok: false, reasonCode: 'OPERATION_IN_PROGRESS' });
    }
    open(); const r: any = await running;
    expect(r.ok).toBe(true); expect(collected().length).toBe(5);
    expect(await lockRecord()).toBeFalsy();                                 // released
    expect(await drain(await (async () => { const p: any = await preview(); return confirm(p.confirmationToken); })())).toMatchObject({ status: 'DELETED', completeness: 'PROVEN' });
    expect(collected()).toEqual([]);
  });
  it('two concurrent refreshNow calls: exactly one collects, the other is refused', async () => {
    const open = opened();
    const a = call('refreshNow', {});
    await vi.waitFor(async () => { expect(await lockRecord()).toBeTruthy(); });
    const b: any = await call('refreshNow', {});
    expect(b).toMatchObject({ ok: false, errorCode: 'OPERATION_IN_PROGRESS' });
    open(); expect(((await a) as any).ok).toBe(true); expect(collected().length).toBe(5);
  });
  it('refreshNow cannot start while a deletion job is open (interrupted job), and the open job then completes with nothing re-created', async () => {
    await call('refreshNow', {}); expect(collected().length).toBe(5);
    const p: any = await preview(); const real = state.fake.kvs.batchDelete; state.fake.kvs.batchDelete = async () => { throw new TypeError('worker killed'); };
    const interrupted: any = await confirm(p.confirmationToken); state.fake.kvs.batchDelete = real;
    expect(interrupted.status).toBe('PARTIAL'); expect(state.kv.has('ft:delete:job:v1')).toBe(true);
    const refused: any = await call('refreshNow', {});
    expect(refused).toMatchObject({ ok: false, errorCode: 'DELETION_IN_PROGRESS' });
    expect(await lockRecord()).toBeFalsy();                                 // the refused collection released its lease
    expect(await drain(await del({ action: 'CONTINUE' }))).toMatchObject({ status: 'DELETED', completeness: 'PROVEN' });
    expect(collected()).toEqual([]);
    expect(((await call('refreshNow', {})) as any).ok).toBe(true);        // after the job is closed, collection works again
  });
  it('a collection that FAILS releases the lease (no stuck lock) and reports a structured error', async () => {
    state.jiraDown = true;
    const r: any = await call('refreshNow', {});
    expect(r.ok).toBe(false); expect(await lockRecord()).toBeFalsy();
    state.jiraDown = false; expect(((await call('refreshNow', {})) as any).ok).toBe(true);
  });
  it('a lock that cannot be established (storage fault) refuses collection and deletion: nothing runs unprotected', async () => {
    const { kvs } = await import('@forge/kvs'); const ent = (kvs as any).entity; (kvs as any).entity = () => ({ set: async () => { throw new TypeError('entity store unavailable'); }, get: async () => undefined });
    try {
      expect(await call('refreshNow', {})).toMatchObject({ ok: false, errorCode: 'LOCK_UNAVAILABLE' }); expect(collected()).toEqual([]);
      expect(await del({ action: 'PREVIEW' })).toMatchObject({ ok: false, reasonCode: 'LOCK_UNAVAILABLE' });
    } finally { (kvs as any).entity = ent; }
  });
  it('an expired lease (holder crashed) is taken over; a live one is not', async () => {
    const { kvs } = await import('@forge/kvs');
    await (kvs as any).entity(SCAN_LOCK_ENTITY).set(SCAN_LOCK_ID, { owner: 'dead', generation: 4, acquiredAt: 1, expiresAt: Date.now() + LOCK_LEASE_MS, purpose: 'collect' });
    expect(await call('refreshNow', {})).toMatchObject({ ok: false, errorCode: 'OPERATION_IN_PROGRESS' });          // live lease of another holder
    await (kvs as any).entity(SCAN_LOCK_ENTITY).set(SCAN_LOCK_ID, { owner: 'dead', generation: 4, acquiredAt: 1, expiresAt: Date.now() - 1000, purpose: 'collect' });
    expect(((await call('refreshNow', {})) as any).ok).toBe(true);                                                  // expired: taken over
    expect(await lockRecord()).toBeFalsy();
  });
  it('a stale release by a previous holder cannot free the lease of the current one', async () => {
    const a = await acquireLock('collect'); expect(a.acquired).toBe(true);
    expect(await releaseLock('not-the-owner')).toBe(false);
    expect((await acquireLock('delete')).acquired).toBe(false);
    expect(await releaseLock((a as any).owner)).toBe(true);
  });
  it('interleaving matrix: refreshNow attempted between every step of an open deletion never succeeds while the job is open and leaves no collection key behind a DELETED/PROVEN result', async () => {
    await call('refreshNow', {});
    for (let i = 0; i < 230; i++) { state.kv.set(`audit_snapshot:record:cloud-store-1:${i}`, { i }); state.fake.track(`audit_snapshot:record:cloud-store-1:${i}`); }
    const p: any = await preview();
    let r: any = await confirm(p.confirmationToken); const attempts: any[] = [];
    for (let i = 0; i < 80 && r.status === 'IN_PROGRESS'; i++) {
      attempts.push(await call('refreshNow', {}));                          // between every step, while the job is open
      r = await del({ action: 'CONTINUE' });
    }
    expect(attempts.length).toBeGreaterThan(0);
    expect(attempts.every((a) => a.ok === false && a.errorCode === 'DELETION_IN_PROGRESS')).toBe(true);
    expect(r).toMatchObject({ status: 'DELETED', completeness: 'PROVEN' });
    expect(collected()).toEqual([]);
  });
});
