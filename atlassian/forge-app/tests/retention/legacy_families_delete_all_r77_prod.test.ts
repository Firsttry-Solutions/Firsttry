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


const CTX = { cloudId: 'cloud-store-1', installContext: 'ari:cloud:jira::site/cloud-store-1', accountId: 'admin-1' };
const call = async (functionKey: string, payload: any = {}) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey, payload }, context: CTX, ...payload }); };
const deleteAll = async () => {
  const p: any = await call('ft_deleteSnapshots_v1', { action: 'PREVIEW' });
  let r: any = await call('ft_deleteSnapshots_v1', { action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
  for (let i = 0; i < 60 && r.status === 'IN_PROGRESS'; i++) r = await call('ft_deleteSnapshots_v1', { action: 'CONTINUE' });
  return r;
};
const KEEP = new Set(['ft:delete:token:v1']);   // spent-confirmation tombstone
beforeEach(() => { state.kv.clear(); state.legacyKeys.clear(); state.fake.reset(); state.admin = true; });

describe('HOTFIX r77-prod-3-0-0: delete-all and the legacy plain-KVS families (real writers, production resolver)', () => {
  it('seeding through the real writers stores data in every family', async () => {
    const { seedAllLegacyFamilies, familiesPresent } = await import('../support/legacyFamilySeeds.mts');
    const { LEGACY_FAMILY_IDS } = await import('../../src/infra/legacyStorageFamilies');
    const failed = await seedAllLegacyFamilies();
    expect(failed).toEqual([]);
    state.kv.set('snapshot:meta:tenant-x', { t: 1 }); state.fake.track('snapshot:meta:tenant-x');   // ensureFirstSnapshot writer is exercised separately below
    expect(familiesPresent([...state.kv.keys()]).sort()).toEqual([...LEGACY_FAMILY_IDS].sort());
  });
  it('delete-all removes every legacy family key and only then reports DELETED', async () => {
    const { seedAllLegacyFamilies } = await import('../support/legacyFamilySeeds.mts');
    const { legacyFamilyOfKey } = await import('../../src/infra/legacyStorageFamilies');
    await call('ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' });
    await seedAllLegacyFamilies(); state.kv.set('snapshot:meta:tenant-x', { t: 1 }); state.fake.track('snapshot:meta:tenant-x');
    state.kv.set('ft:install:marker:v1', { installedAt: 'x' }); state.kv.set('ft:monitoring:config', { enabled: false });
    const before = [...state.kv.keys()].filter((k) => legacyFamilyOfKey(k) !== null);
    expect(before.length).toBeGreaterThan(20);
    const r: any = await deleteAll();
    const left = [...state.kv.keys()].filter((k) => legacyFamilyOfKey(k) !== null && !KEEP.has(k));
    console.log('PRODMAINT_RESULT', JSON.stringify({ status: r.status, completeness: r.completeness, reasonCode: r.reasonCode, before: before.length, left: left.length, leftKeys: left }));
    expect(left, 'legacy keys that survive delete-all').toEqual([]);
    expect(r.status).toBe('DELETED');
    expect(state.kv.get('ft:install:marker:v1'), 'installation setting is out of scope by design').toBeDefined();
    expect(state.kv.get('ft:monitoring:config')).toBeDefined();
  }, 60_000);
  it('negative control: a key no family declares survives (the assertion is not vacuous)', async () => {
    const { seedAllLegacyFamilies } = await import('../support/legacyFamilySeeds.mts');
    await seedAllLegacyFamilies(); state.kv.set('statusSnapshotX:probe', { x: 1 }); state.fake.track('statusSnapshotX:probe');
    await deleteAll();
    expect(state.kv.has('statusSnapshotX:probe')).toBe(true);
  }, 60_000);
  it('real shipped resolvers (dashboard view, trust snapshot export, first snapshot, sellability panels, collection) write legacy keys; delete-all removes them all', async () => {
    const { legacyFamilyOfKey } = await import('../../src/infra/legacyStorageFamilies');
    for (const [fk, pl] of [['getStatusSnapshot', {}], ['ft_getDashboardState_v1', { action: 'RUN_ACCESS_REVIEW' }], ['exportTrustSnapshot', {}], ['ensureFirstSnapshot', {}], ['ft_getEnterpriseSellabilityPanels_v1', {}], ['refreshNow', {}]] as [string, any][]) await call(fk, pl);
    const written = [...state.kv.keys()].filter((k) => legacyFamilyOfKey(k) !== null);
    expect(written.length, 'the shipped resolvers wrote legacy-family keys').toBeGreaterThanOrEqual(4);
    expect(written.some((k) => k.startsWith('ft:collect:v1:')), 'refreshNow wrote its collection keys under the compliant prefix').toBe(true);
    expect(written.some((k) => k.startsWith('t/')), 'no slash key is written').toBe(false);
    const r: any = await deleteAll();
    expect([...state.kv.keys()].filter((k) => legacyFamilyOfKey(k) !== null && !KEEP.has(k))).toEqual([]);
    expect([...state.kv.keys()].filter((k) => /^ft:snapshot:governance:|^ft:chain:v2:e:/.test(k))).toEqual([]);
    expect(r.status).toBe('DELETED');
  }, 60_000);
  it('a legacy-family record that appears after the review is not authorised: the result is never DELETED while it stands', async () => {
    const { seedAllLegacyFamilies } = await import('../support/legacyFamilySeeds.mts');
    await seedAllLegacyFamilies();
    const p: any = await call('ft_deleteSnapshots_v1', { action: 'PREVIEW' });
    state.kv.set('audit_snapshot:index:late', { late: true }); state.fake.track('audit_snapshot:index:late');
    let r: any = await call('ft_deleteSnapshots_v1', { action: 'CONFIRM', confirmationToken: p.confirmationToken, typedConfirmation: 'DELETE' });
    for (let i = 0; i < 60 && r.status === 'IN_PROGRESS'; i++) r = await call('ft_deleteSnapshots_v1', { action: 'CONTINUE' });
    expect(r.status).not.toBe('DELETED');
    expect(state.kv.has('audit_snapshot:index:late') ? r.ok : true).not.toBe(true);
  }, 60_000);
  it('hostile: an administrator context with NO tenant identity is refused (NO_TENANT_CONTEXT); the phase6 tenant-first keys are never reported PROVEN/DELETED and nothing is deleted', async () => {
    const { seedAllLegacyFamilies } = await import('../support/legacyFamilySeeds.mts');
    await seedAllLegacyFamilies();
    state.kv.set('cloud-store-1:phase6_snapshot:x', { p: 1 }); state.fake.track('cloud-store-1:phase6_snapshot:x');
    const { handler } = await import('../../src/gadget-resolver');
    const noId = (payload: any) => (handler as any)({ call: { functionKey: 'ft_deleteSnapshots_v1', payload }, context: { accountId: 'admin-1' }, ...payload });
    const before = [...state.kv.keys()].sort();
    for (const payload of [{ action: 'PREVIEW' }, { action: 'CONFIRM', confirmationToken: 'a'.repeat(32), typedConfirmation: 'DELETE' }]) {
      const out: any = await noId(payload);
      expect(out).toMatchObject({ ok: false, reasonCode: 'NO_TENANT_CONTEXT' });
      expect(out.status).not.toMatch(/DELETED|PREVIEW/); expect(out.completeness).not.toBe('PROVEN');
    }
    expect([...state.kv.keys()].sort(), 'nothing deleted').toEqual(before);
    expect(before.filter((k) => /^cloud-store-1:phase6_/.test(k)).length).toBeGreaterThan(0);
  });
});
