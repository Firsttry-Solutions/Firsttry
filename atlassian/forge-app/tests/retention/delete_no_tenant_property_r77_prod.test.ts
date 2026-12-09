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


const KEEP = new Set(['ft:delete:token:v1']);   // spent-confirmation tombstone
beforeEach(() => { state.kv.clear(); state.legacyKeys.clear(); state.fake.reset(); state.admin = true; });


const ADMIN = 'admin-1', TENANT = 'cloud-store-1';
const callCtx = async (payload: any, context: any) => { const { handler } = await import('../../src/gadget-resolver'); return (handler as any)({ call: { functionKey: 'ft_deleteSnapshots_v1', payload }, context, ...payload }); };
const phase6 = () => [...state.kv.keys()].filter((k) => /^cloud-store-1:phase6_/.test(k));
const seed = async () => { const { seedAllLegacyFamilies } = await import('../support/legacyFamilySeeds.mts'); await seedAllLegacyFamilies(); state.kv.set('cloud-store-1:phase6_snapshot:x', { p: 1 }); state.fake.track('cloud-store-1:phase6_snapshot:x'); };
const NO_TENANT: Array<[string, any]> = [
  ['accountId only', { accountId: ADMIN }],
  ['empty cloudId', { accountId: ADMIN, cloudId: '' }],
  ['whitespace cloudId', { accountId: ADMIN, cloudId: '   ' }],
  ['null identity fields', { accountId: ADMIN, cloudId: null, installationId: null }],
  ['undefined identity fields', { accountId: ADMIN, cloudId: undefined, installationId: undefined }],
  ['invalid segment (colon)', { accountId: ADMIN, cloudId: 'a:b' }],
  ['invalid segment (space/slash)', { accountId: ADMIN, cloudId: 'a b/c', installationId: '../x' }],
  ['over-long segment', { accountId: ADMIN, cloudId: 'x'.repeat(81) }],
  ['non-string identity', { accountId: ADMIN, cloudId: 42, installationId: {} }],
];
describe('R77 hotfix delete tool property: no tenant identity can never yield DELETED/PROVEN', () => {
  it.each(NO_TENANT)('PREVIEW and CONFIRM (valid token issued with identity, replayed without) are refused, nothing deleted: %s', async (_n, ctx) => {
    await seed();
    const pv: any = await callCtx({ action: 'PREVIEW' }, { accountId: ADMIN, cloudId: TENANT, installContext: 'ari:cloud:jira::site/' + TENANT });
    expect(pv.status).toBe('PREVIEW');
    const before = [...state.kv.keys()].sort(); const p6 = phase6(); expect(p6.length).toBeGreaterThan(0);
    for (const action of ['PREVIEW', 'CONFIRM']) {
      const out: any = await callCtx({ action, confirmationToken: pv.confirmationToken, typedConfirmation: 'DELETE' }, ctx);
      expect(out, action).toMatchObject({ ok: false, reasonCode: 'NO_TENANT_CONTEXT' });
      expect(out.status).not.toBe('DELETED'); expect(out.completeness).not.toBe('PROVEN');
    }
    expect([...state.kv.keys()].sort()).toEqual(before);
    expect(state.kv.has('ft:delete:job:v1') || state.kv.has('ft:delete:job')).toBe(false);
  }, 60_000);
  it.each(NO_TENANT)('CONTINUE with no open job is refused and deletes nothing: %s', async (_n, ctx) => {
    await seed(); const before = [...state.kv.keys()].sort();
    const out: any = await callCtx({ action: 'CONTINUE' }, ctx);
    expect(out.ok).toBe(false); expect(out.status).not.toBe('DELETED'); expect(out.completeness).not.toBe('PROVEN');
    expect([...state.kv.keys()].sort()).toEqual(before);
  }, 60_000);
  it.each(NO_TENANT.flatMap(([n, c]) => [[n + ' / tenantPrefixes: []', c, 'empty'], [n + ' / tenantPrefixes absent (3.0.0-era job)', c, 'absent']] as Array<[string, any, string]>))('CONTINUE of an open job that recorded no tenant prefixes never reports DELETED/PROVEN while phase6 keys exist: %s', async (_n, ctx, variant) => {
    await seed();
    const { DELETE_TOKEN_KEY, DELETE_JOB_KEY } = await import('../../src/resolvers/ft_deleteSnapshots_v1');
    await callCtx({ action: 'PREVIEW' }, { accountId: ADMIN, cloudId: TENANT, installContext: 'ari:cloud:jira::site/' + TENANT });
    const rec: any = state.kv.get(DELETE_TOKEN_KEY);
    const keep = (rec.keys as string[]).map((k, i) => [k, rec.hashes[i]] as const).filter(([k]) => !/^cloud-store-1:phase6_/.test(k));
    expect(keep.length).toBeLessThan(rec.keys.length);
    const job: any = { jobId: 'b'.repeat(32), startedAtMs: Date.now(), fingerprintRef: String(rec.fingerprint).slice(0, 16), keys: keep.map((x) => x[0]), hashes: keep.map((x) => x[1]), ptr: rec.ptr ?? {}, legacy: rec.legacy ?? null, mode: rec.mode, completeness: rec.completeness, range: rec.range ?? null };
    if (variant === 'empty') job.tenantPrefixes = [];
    state.kv.set(DELETE_JOB_KEY, job); state.fake.track(DELETE_JOB_KEY);
    const p6 = phase6(); expect(p6.length).toBeGreaterThan(0);
    let r: any = null, claimed = false;
    for (let i = 0; i < 60; i++) { r = await callCtx({ action: 'CONTINUE' }, ctx); if (r?.status === 'DELETED' || r?.completeness === 'PROVEN') claimed = true; if (r?.status !== 'IN_PROGRESS') break; }
    expect(claimed, 'result ' + JSON.stringify({ status: r?.status, reasonCode: r?.reasonCode, completeness: r?.completeness })).toBe(false);
    expect(r).toMatchObject({ status: 'DELETED_IDENTIFIED', completeness: 'IDENTIFIED_ONLY' });
    expect(phase6(), 'phase6 keys untouched').toEqual(p6);
  }, 60_000);
});
