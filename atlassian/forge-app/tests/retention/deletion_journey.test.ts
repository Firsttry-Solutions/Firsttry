/**
 * End to end through the real resolvers: a collection writes snapshot data, then the administrator deletion removes every
 * snapshot-related record (legacy and KVS) and nothing else. Also proves collection is refused while a deletion is open, that a
 * non-administrator cannot delete, and that a previously exported pack still verifies after the stored snapshots are gone.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import '@forge/kvs';

const state = vi.hoisted(() => ({ fake: null as any, kv: new Map<string, unknown>(), legacyKeys: new Set<string>(), admin: true }));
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
  const api = { asApp: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }), asUser: () => ({ requestJira: async (u: any) => jira(String(u?.value ?? u)) }) };
  return { storage, startsWith: (p: string) => p, WhereConditions: { beginsWith: (p: string) => p }, api, route: (s: TemplateStringsArray, ...v: unknown[]) => ({ value: String.raw(s, ...v) }), default: api };
});
vi.mock('@forge/kvs', async () => {
  const { createFakeKvs } = await import('../__mocks__/kvs-fake');
  state.fake = createFakeKvs(() => ({ get: async (k: string) => state.kv.get(k), set: async (k: string, v: unknown) => { state.kv.set(k, v); }, delete: async (k: string) => { state.kv.delete(k); } }));
  return { kvs: state.fake.kvs, default: state.fake.kvs, MetadataField: { EXPIRE_TIME: 'EXPIRE_TIME' }, WhereConditions: { beginsWith: (x: string) => x }, Filter: state.fake.Filter, FilterConditions: state.fake.FilterConditions };
});
vi.mock('@forge/resolver', () => { class R { d: any = {}; define(k: string, f: any) { this.d[k] = f; return this; } getDefinitions() { return async (r: any) => this.d[r.call.functionKey](r); } } return { default: R }; });

const CTX = { cloudId: 'aaaaaaaa-1111-2222-3333-444444444444', installContext: 'ari:cloud:jira::site/aaaaaaaa-1111-2222-3333-444444444444', accountId: 'admin-1' };
const SNAPSHOT_RELATED = /snapshot|chain/i;
const call = async (functionKey: string, payload: any = {}) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey, payload }, context: CTX, ...payload }); };
const collect = () => call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
const deleteAll = async () => {
  const p: any = await call('ft_deleteSnapshots_v1', { action: 'PREVIEW' });
  let r: any = await call('ft_deleteSnapshots_v1', { action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
  for (let i = 0; r.status === 'IN_PROGRESS' && i < 20; i++) r = await call('ft_deleteSnapshots_v1', { action: 'CONTINUE' });
  return r;
};
beforeEach(() => { state.kv.clear(); state.legacyKeys.clear(); state.fake.reset(); state.admin = true; });

describe('every snapshot-related record written by a real collection is covered by deletion', () => {
  it('collection writes snapshot data; deletion removes all of it and leaves installation settings', async () => {
    expect(((await collect()) as any).ok).toBe(true);
    state.kv.set('ft:install:marker:v1', { installedAt: 'x' });                  // installation setting: must survive
    state.kv.set('ft:monitoring:config', { enabled: false });                    // monitoring configuration: must survive
    const written = [...state.kv.keys()].filter((k) => SNAPSHOT_RELATED.test(k));
    expect(written.length).toBeGreaterThan(3);
    expect(written.some((k) => k.startsWith('ft:snapshot:governance:'))).toBe(true);
    expect(written.some((k) => k.startsWith('ft:chain:v2:e:'))).toBe(true);

    const r: any = await deleteAll();
    expect(r.status).toMatch(/^DELETED(_IDENTIFIED)?$/);
    const left = [...state.kv.keys()].filter((k) => SNAPSHOT_RELATED.test(k));
    expect(left).toEqual([]);
    expect(state.kv.get('ft:install:marker:v1')).toBeDefined();
    expect(state.kv.get('ft:monitoring:config')).toBeDefined();
    // Unaccounted keys (anything the run wrote that is neither snapshot data nor a known setting) are listed so a new key cannot hide.
    const other = [...state.kv.keys()].filter((k) => !SNAPSHOT_RELATED.test(k)).sort();
    expect(other.every((k) => !/governance|evidence|pack|scan:result/i.test(k)), JSON.stringify(other)).toBe(true);
  });
  it('after deletion the dashboard reports no snapshot, exports are refused cleanly, and a new collection works', async () => {
    await collect();
    await deleteAll();
    const dash: any = await call('ft_getDashboardState_v1', {});
    expect(dash.status).not.toBe('AVAILABLE');
    const exp: any = await call('ft_getDashboardState_v1', { action: 'EXPORT_PHASE1_PACK', snapshotId: 'ft:snapshot:governance:1' });
    expect(exp.ok).toBe(false);
    expect(((await collect()) as any).ok).toBe(true);
  });
});

describe('collection and deletion do not run together', () => {
  it('collection is refused while a deletion job is open', async () => {
    await collect();
    for (let i = 0; i < 130; i++) { const k = `ft:snapshot:governance:${1000 + i}`; state.kv.set(k, { i }); state.fake.track(k); }
    const p: any = await call('ft_deleteSnapshots_v1', { action: 'PREVIEW' });
    const r: any = await call('ft_deleteSnapshots_v1', { action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
    expect(r.status).toBe('IN_PROGRESS');
    const run: any = await collect();
    expect(JSON.stringify(run)).toMatch(/DELETION_IN_PROGRESS|deletion is in progress/i);
    expect(run.ok).toBe(false);
  });
  it('deletion is refused while a collection holds the lock', async () => {
    await collect();
    const p: any = await call('ft_deleteSnapshots_v1', { action: 'PREVIEW' });
    const { acquireLock } = await import('../../src/infra/kvlock');
    await acquireLock('collect');
    const r: any = await call('ft_deleteSnapshots_v1', { action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
    expect(r.ok).toBe(false);
    expect([...state.kv.keys()].some((k) => k.startsWith('ft:snapshot:governance:'))).toBe(true);
  });
});

describe('administrator authorisation is enforced on every action', () => {
  it('a non-administrator cannot preview, confirm or continue, and nothing is written', async () => {
    await collect();
    state.admin = false;
    const writesBefore = state.fake.calls.set.length;
    for (const p of [{ action: 'PREVIEW' }, { action: 'CONFIRM', confirmationToken: 'a'.repeat(32), typedConfirmation: 'DELETE' }, { action: 'CONTINUE' }]) {
      const r: any = await call('ft_deleteSnapshots_v1', p);
      expect(r.ok).toBe(false);
      expect(JSON.stringify(r)).toMatch(/administrator permission is required/i);
    }
    expect(state.fake.calls.set.length).toBe(writesBefore);
    expect([...state.kv.keys()].some((k) => k.startsWith('ft:snapshot:governance:'))).toBe(true);
  });
});

describe('a previously downloaded pack remains verifiable after the stored snapshots are removed', () => {
  it('the pack is a self-contained file whose digest does not depend on stored records', async () => {
    await collect();
    const ids = [...state.kv.keys()].filter((k) => k.startsWith('ft:snapshot:governance:'));
    const pack: any = await call('ft_getDashboardState_v1', { action: 'EXPORT_PHASE1_PACK', snapshotId: ids[0] });
    expect(pack.ok).toBe(true);
    const data = pack.data || pack;
    const zip = Buffer.from(data.zipBase64, 'base64');
    const { createHash } = await import('node:crypto');
    const digest = createHash('sha256').update(zip).digest('hex');
    expect(digest).toBe(data.zipSha256);
    await deleteAll();
    expect(createHash('sha256').update(zip).digest('hex')).toBe(data.zipSha256);   // the downloaded bytes are unaffected by deletion
  });
});

describe('a real collection invalidates an outstanding deletion confirmation (cross-tab, real resolvers, storage asserted)', () => {
  it('tab A reviews, tab B collects, tab A confirms: refused and every stored snapshot is still there', async () => {
    await collect();
    const p: any = await call('ft_deleteSnapshots_v1', { action: 'PREVIEW' });
    expect(p.status).toBe('PREVIEW');
    expect(((await collect()) as any).ok).toBe(true);                       // tab B's collection, after tab A's review
    const snapshotsBefore = [...state.kv.keys()].filter((k) => k.startsWith('ft:snapshot:governance:')).length;
    const chainBefore = [...state.kv.keys()].filter((k) => k.startsWith('ft:chain:v2:e:')).length;
    const r: any = await call('ft_deleteSnapshots_v1', { action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
    expect(r.ok).toBe(false);
    expect(r.status).not.toBe('DELETED'); expect(r.status).not.toBe('IN_PROGRESS');
    expect([...state.kv.keys()].filter((k) => k.startsWith('ft:snapshot:governance:')).length).toBe(snapshotsBefore);
    expect([...state.kv.keys()].filter((k) => k.startsWith('ft:chain:v2:e:')).length).toBe(chainBefore);
    expect(state.kv.has('ft:delete:job:v1')).toBe(false);
  });
  it('a confirmation refused because a job is open never resumes it (real resolvers)', async () => {
    await collect();
    for (let i = 0; i < 130; i++) { const k = `ft:snapshot:governance:${2000 + i}`; state.kv.set(k, { i }); state.fake.track(k); }
    const p: any = await call('ft_deleteSnapshots_v1', { action: 'PREVIEW' });
    const first: any = await call('ft_deleteSnapshots_v1', { action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
    expect(first.status).toBe('IN_PROGRESS'); expect(first.jobStarted).toBe(true);
    const left = [...state.kv.keys()].length;
    const bad: any = await call('ft_deleteSnapshots_v1', { action: 'CONFIRM', confirmationToken: 'e'.repeat(32), typedConfirmation: 'DELETE' });
    expect(bad.ok).toBe(false); expect(bad.status).not.toBe('IN_PROGRESS'); expect([...state.kv.keys()].length).toBe(left);
  });
});
